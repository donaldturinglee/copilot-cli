/**
 * CLI binary lifecycle & diagnostic log handlers:
 * - `copilot up` (`upHandler`)
 * - `copilot rollback` (`rollbackHandler`)
 * - `copilot log error` (`logErrorHandler`)
 * - `copilot log export` (`logExportHandler`)
 */

import { mkdir, readFile, writeFile } from 'fs/promises'
import { dirname, join, resolve } from 'path'
import {
  getInMemoryBootstrapErrorLog,
  getOriginalCwd,
  getSessionId,
} from '../../bootstrap/state.js'
import { getDebugLogPath } from '../../utilities/debug.js'
import { parseJsonl } from '../../utilities/json.js'
import { getInMemoryErrors } from '../../utilities/log.js'
import {
  checkInstall,
  detectPackageManager,
  getPackageManagerUpgradeCommand,
  installLatest,
  listInstalledVersions,
  rollbackInstalledVersion,
} from '../../utilities/native_installer/index.js'
import { findProjectDir } from '../../utilities/session_storage_portable.js'
import { jsonStringify } from '../../utilities/slow_operations.js'

export interface UpHandlerOptions {
  target?: string
  force?: boolean
  baseDirOverride?: string
  checkOnly?: boolean
  silent?: boolean
  execPath?: string
  env?: NodeJS.ProcessEnv
  fetchBinaryFn?: (version: string) => Promise<{ version: string; data: Buffer }>
}

export interface RollbackHandlerOptions {
  baseDirOverride?: string
  currentVersion?: string
  silent?: boolean
}

export interface LogErrorHandlerOptions {
  limit?: number
  json?: boolean
  silent?: boolean
}

export interface LogExportHandlerOptions {
  sessionId?: string
  cwd?: string
  silent?: boolean
}

export interface ErrorLogRecord {
  timestamp: string
  error: string
  source: 'bootstrap' | 'runtime' | 'debug_file'
}

export interface DiagnosticLogBundle {
  exportedAt: string
  sessionId: string
  cwd: string
  platform: NodeJS.Platform
  arch: string
  runtimeVersion: string
  errors: ErrorLogRecord[]
  debugLogPath: string
  debugLogTail: string | null
  sessionTranscript: unknown[]
}

function emitStdout(text: string, silent?: boolean): string {
  if (!silent) {
    process.stdout.write(text.endsWith('\n') ? text : `${text}\n`)
  }
  return text
}

function emitStderr(text: string, silent?: boolean): string {
  if (!silent) {
    process.stderr.write(text.endsWith('\n') ? text : `${text}\n`)
  }
  return text
}

export async function upHandler(opts?: UpHandlerOptions): Promise<string> {
  const pm =
    opts?.baseDirOverride && opts.execPath === undefined && opts.env === undefined
      ? 'native'
      : detectPackageManager({
          execPath: opts?.execPath,
          env: opts?.env,
        })

  if (opts?.checkOnly) {
    const installed = await listInstalledVersions(opts.baseDirOverride)
    const checks = await checkInstall(opts.baseDirOverride)
    const upgradeCmd = getPackageManagerUpgradeCommand(pm)
    const lines: string[] = [
      `Install method: ${pm}`,
      `Installed native versions: ${installed.length > 0 ? installed.join(', ') : 'none'}`,
      ...checks.map(c => c.message),
    ]
    if (upgradeCmd) {
      lines.push(`Upgrade command: ${upgradeCmd}`)
    }
    return emitStdout(lines.join('\n'), opts.silent)
  }

  if (pm !== 'native' && !opts?.force && !opts?.baseDirOverride) {
    const upgradeCmd = getPackageManagerUpgradeCommand(pm)
    const msg = upgradeCmd
      ? `Copilot CLI is managed by ${pm}. Run \`${upgradeCmd}\` to upgrade (or pass --force for native self-install).`
      : `Copilot CLI is managed by ${pm}.`
    return emitStdout(msg, opts?.silent)
  }

  const result = await installLatest({
    target: opts?.target,
    force: opts?.force,
    baseDirOverride: opts?.baseDirOverride,
    fetchBinaryFn: opts?.fetchBinaryFn,
  })

  const message = result.messages.map(m => m.message).join('\n')
  if (!result.success) {
    process.exitCode = 1
    return emitStderr(message, opts?.silent)
  }
  return emitStdout(message, opts?.silent)
}

export async function rollbackHandler(
  targetVersion?: string,
  opts?: RollbackHandlerOptions,
): Promise<string> {
  const res = await rollbackInstalledVersion({
    targetVersion,
    currentVersion: opts?.currentVersion,
    baseDirOverride: opts?.baseDirOverride,
  })

  if (!res.success) {
    process.exitCode = 1
    return emitStderr(res.message, opts?.silent)
  }
  return emitStdout(res.message, opts?.silent)
}

async function collectAllErrorRecords(): Promise<ErrorLogRecord[]> {
  const records: ErrorLogRecord[] = []
  const seen = new Set<string>()

  const addUnique = (rec: ErrorLogRecord): void => {
    const key = `${rec.timestamp}::${rec.error}`
    if (seen.has(key)) return
    seen.add(key)
    records.push(rec)
  }

  for (const item of getInMemoryBootstrapErrorLog()) {
    addUnique({
      timestamp: item.timestamp,
      error: item.error,
      source: 'bootstrap',
    })
  }

  for (const item of getInMemoryErrors()) {
    addUnique({
      timestamp: item.timestamp,
      error: item.error,
      source: 'runtime',
    })
  }

  const debugPath = getDebugLogPath()
  try {
    const rawDebug = await readFile(debugPath, 'utf-8')
    for (const line of rawDebug.split('\n')) {
      const trimmed = line.trim()
      if (!trimmed || !trimmed.includes('[ERROR]')) continue
      const match = /^(\S+)\s+\[ERROR\]\s+(.*)$/.exec(trimmed)
      if (match?.[1] && match[2]) {
        addUnique({
          timestamp: match[1],
          error: match[2],
          source: 'debug_file',
        })
      } else {
        addUnique({
          timestamp: new Date(0).toISOString(),
          error: trimmed,
          source: 'debug_file',
        })
      }
    }
  } catch {
    // Debug log file does not exist yet
  }

  return records
}

export async function logErrorHandler(
  opts?: LogErrorHandlerOptions,
): Promise<string> {
  const allErrors = await collectAllErrorRecords()
  const limited =
    opts?.limit !== undefined && opts.limit > 0
      ? allErrors.slice(-opts.limit)
      : allErrors

  const formatted = opts?.json
    ? jsonStringify(limited, null, 2)
    : limited.length === 0
      ? 'No errors logged.'
      : limited
          .map(entry => `[${entry.timestamp}] (${entry.source}) ${entry.error}`)
          .join('\n')

  return emitStdout(formatted, opts?.silent)
}

const MAX_DEBUG_TAIL_CHARS = 65_536

async function readDebugLogTail(debugPath: string): Promise<string | null> {
  try {
    const content = await readFile(debugPath, 'utf-8')
    if (content.length <= MAX_DEBUG_TAIL_CHARS) {
      return content
    }
    return content.slice(-MAX_DEBUG_TAIL_CHARS)
  } catch {
    return null
  }
}

async function readSessionTranscriptEntries(
  cwd: string,
  sessionId: string,
): Promise<unknown[]> {
  try {
    const projectDir = await findProjectDir(cwd)
    if (!projectDir) {
      return []
    }
    const transcriptPath = join(projectDir, `${sessionId}.jsonl`)
    const raw = await readFile(transcriptPath, 'utf-8')
    return parseJsonl<unknown>(raw)
  } catch {
    return []
  }
}

export async function logExportHandler(
  outputPath?: string,
  opts?: LogExportHandlerOptions,
): Promise<string> {
  const targetSessionId = opts?.sessionId?.trim() || getSessionId()
  const targetCwd = opts?.cwd?.trim() || getOriginalCwd() || process.cwd()
  const debugLogPath = getDebugLogPath()

  const [errors, debugLogTail, sessionTranscript] = await Promise.all([
    collectAllErrorRecords(),
    readDebugLogTail(debugLogPath),
    readSessionTranscriptEntries(targetCwd, targetSessionId),
  ])

  const bundle: DiagnosticLogBundle = {
    exportedAt: new Date().toISOString(),
    sessionId: targetSessionId,
    cwd: targetCwd,
    platform: process.platform,
    arch: process.arch,
    runtimeVersion: process.version,
    errors,
    debugLogPath,
    debugLogTail,
    sessionTranscript,
  }

  const serialized = jsonStringify(bundle, null, 2)

  if (outputPath && outputPath.trim()) {
    const resolvedPath = resolve(outputPath.trim())
    await mkdir(dirname(resolvedPath), { recursive: true })
    await writeFile(resolvedPath, `${serialized}\n`, 'utf-8')
    return emitStdout(`Exported diagnostic logs to ${resolvedPath}`, opts?.silent)
  }

  return emitStdout(serialized, opts?.silent)
}
