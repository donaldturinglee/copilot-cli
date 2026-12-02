import { type ChildProcess, spawn } from 'child_process'
import { createInterface } from 'readline'
import { jsonParse, jsonStringify } from '../utilities/slow_operations.js'
import { extractActivitySummaryFromMessage } from './bridge_messaging.js'
import type {
  SessionActivity,
  SessionDoneStatus,
  SessionHandle,
  SessionSpawner,
  SessionSpawnOpts,
} from './types.js'

const MAX_ACTIVITIES = 10
const MAX_STDERR_LINES = 10

export function safeFilenameId(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]/g, '_')
}

export type PermissionRequest = {
  type: 'control_request'
  request_id: string
  request: {
    subtype: 'can_use_tool'
    tool_name: string
    input: Record<string, unknown>
    tool_use_id: string
  }
}

export type SessionSpawnerDeps = {
  execPath: string
  scriptArgs: string[]
  env: NodeJS.ProcessEnv
  verbose: boolean
  sandbox: boolean
  debugFile?: string
  permissionMode?: string
  onDebug: (msg: string) => void
  onActivity?: (sessionId: string, activity: SessionActivity) => void
  onPermissionRequest?: (
    sessionId: string,
    request: PermissionRequest,
    accessToken: string,
  ) => void
  spawnFn?: typeof spawn
}

function extractHumanUserText(msg: Record<string, unknown>): string | undefined {
  if (msg['parent_tool_use_id'] != null || msg['isSynthetic'] || msg['isReplay']) {
    return undefined
  }
  const inner = msg['message'] as { content?: unknown } | undefined
  const content = inner?.content
  if (typeof content === 'string') {
    const trimmed = content.trim()
    return trimmed || undefined
  }
  if (Array.isArray(content)) {
    for (const block of content) {
      if (
        block &&
        typeof block === 'object' &&
        (block as Record<string, unknown>)['type'] === 'text' &&
        typeof (block as Record<string, unknown>)['text'] === 'string'
      ) {
        const trimmed = ((block as Record<string, unknown>)['text'] as string).trim()
        if (trimmed) return trimmed
      }
    }
  }
  return undefined
}

export function createSessionSpawner(deps: SessionSpawnerDeps): SessionSpawner {
  const spawnImpl = deps.spawnFn ?? spawn

  return {
    spawn(opts: SessionSpawnOpts, dir: string): SessionHandle {
      const cliArgs: string[] = [
        ...deps.scriptArgs,
        '--print',
        '--sdk-url',
        opts.sdkUrl,
        '--session-id',
        opts.sessionId,
        '--input-format',
        'stream-json',
        '--output-format',
        'stream-json',
        '--replay-user-messages',
      ]
      if (deps.verbose) cliArgs.push('--verbose')
      if (deps.permissionMode) {
        cliArgs.push('--permission-mode', deps.permissionMode)
      }

      let currentAccessToken = opts.accessToken
      const childEnv: NodeJS.ProcessEnv = {
        ...deps.env,
        CLAUDE_CODE_SESSION_ACCESS_TOKEN: currentAccessToken,
        COPILOT_CLI_SESSION_ACCESS_TOKEN: currentAccessToken,
        ...(opts.useCcrV2
          ? {
              CLAUDE_CODE_USE_CCR_V2: '1',
              ...(opts.workerEpoch !== undefined
                ? { CLAUDE_CODE_WORKER_EPOCH: String(opts.workerEpoch) }
                : {}),
            }
          : {}),
      }

      const child: ChildProcess = spawnImpl(deps.execPath, cliArgs, {
        cwd: dir,
        env: childEnv,
        stdio: ['pipe', 'pipe', 'pipe'],
      })

      const activities: SessionActivity[] = []
      const lastStderr: string[] = []
      let currentActivity: SessionActivity | null = null
      let sawFirstUserMessage = false
      let interrupted = false

      if (child.stdout) {
        const rl = createInterface({ input: child.stdout })
        rl.on('line', line => {
          const trimmed = line.trim()
          if (!trimmed) return
          let parsed: unknown
          try {
            parsed = jsonParse(trimmed)
          } catch {
            return
          }
          if (!parsed || typeof parsed !== 'object') return
          const rec = parsed as Record<string, unknown>

          if (
            !sawFirstUserMessage &&
            opts.onFirstUserMessage &&
            rec['type'] === 'user'
          ) {
            const text = extractHumanUserText(rec)
            if (text) {
              sawFirstUserMessage = true
              opts.onFirstUserMessage(text)
            }
          }

          if (rec['type'] === 'control_request') {
            const inner = rec['request'] as Record<string, unknown> | undefined
            if (
              inner?.['subtype'] === 'can_use_tool' &&
              typeof rec['request_id'] === 'string' &&
              typeof inner['tool_name'] === 'string'
            ) {
              deps.onPermissionRequest?.(
                opts.sessionId,
                rec as PermissionRequest,
                currentAccessToken,
              )
            }
          }

          const act = extractActivitySummaryFromMessage(rec)
          if (act) {
            const entry: SessionActivity = {
              type: act.type,
              summary: act.summary,
              timestamp: Date.now(),
            }
            activities.push(entry)
            if (activities.length > MAX_ACTIVITIES) activities.shift()
            currentActivity = entry
            deps.onActivity?.(opts.sessionId, entry)
          }
        })
      }

      if (child.stderr) {
        const errRl = createInterface({ input: child.stderr })
        errRl.on('line', line => {
          if (!line.trim()) return
          lastStderr.push(line)
          if (lastStderr.length > MAX_STDERR_LINES) lastStderr.shift()
          deps.onDebug(`[bridge:child:${opts.sessionId}] ${line}`)
        })
      }

      const done = new Promise<SessionDoneStatus>(resolve => {
        child.once('error', err => {
          deps.onDebug(
            `[bridge:child:${opts.sessionId}] spawn error: ${err.message}`,
          )
          resolve('failed')
        })
        child.once('exit', (code, signal) => {
          if (interrupted || signal === 'SIGTERM' || signal === 'SIGKILL') {
            resolve('interrupted')
          } else if (code === 0) {
            resolve('completed')
          } else {
            resolve('failed')
          }
        })
      })

      function writeStdin(line: string): void {
        if (child.stdin && !child.stdin.destroyed && child.stdin.writable) {
          child.stdin.write(line.endsWith('\n') ? line : `${line}\n`)
        }
      }

      return {
        sessionId: opts.sessionId,
        done,
        activities,
        lastStderr,
        get currentActivity() {
          return currentActivity
        },
        get accessToken() {
          return currentAccessToken
        },
        writeStdin,
        updateAccessToken(token: string) {
          currentAccessToken = token
          writeStdin(
            jsonStringify({
              type: 'update_environment_variables',
              variables: {
                CLAUDE_CODE_SESSION_ACCESS_TOKEN: token,
                COPILOT_CLI_SESSION_ACCESS_TOKEN: token,
              },
            }),
          )
        },
        kill() {
          interrupted = true
          child.kill('SIGTERM')
        },
        forceKill() {
          interrupted = true
          child.kill('SIGKILL')
        },
      }
    },
  }
}
