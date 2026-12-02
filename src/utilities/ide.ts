import { readdirSync, readFileSync } from 'fs'
import { join, resolve } from 'path'
import WebSocket from 'ws'
import { getClaudeConfigHomeDir } from './env_utils.js'
import { safeParseJson } from './json.js'
import { jsonParse, jsonStringify } from './slow_operations.js'

export type IdeSelectionEvent = {
  filePath: string
  text: string
  startLine?: number
  endLine?: number
}

export type IdeAtMentionEvent = {
  filePath: string
  startLine?: number
  endLine?: number
}

export type DetectedIdeInfo = {
  name: string
  port: number
  workspaceFolders: string[]
  url: string
  authToken?: string
  pid?: number
}

export function getIdeLockfileDirectory(): string {
  return join(getClaudeConfigHomeDir(), 'ide')
}

export function discoverIdeLockfiles(
  lockDir: string = getIdeLockfileDirectory(),
  workspaceDir?: string,
): DetectedIdeInfo[] {
  let files: string[]
  try {
    files = readdirSync(lockDir)
  } catch {
    return []
  }

  const normalizedWorkspace = workspaceDir ? resolve(workspaceDir) : null
  const results: DetectedIdeInfo[] = []

  for (const name of files) {
    if (!name.endsWith('.lock')) continue
    const port = Number.parseInt(name.slice(0, -'.lock'.length), 10)
    if (!Number.isSafeInteger(port) || port <= 0) continue

    try {
      const raw = readFileSync(join(lockDir, name), 'utf8')
      const parsed = safeParseJson(raw, false) as {
        workspaceFolders?: string[]
        ideName?: string
        authToken?: string
        pid?: number
      } | null
      if (!parsed) continue
      const folders = Array.isArray(parsed.workspaceFolders)
        ? parsed.workspaceFolders
        : []
      if (
        normalizedWorkspace &&
        folders.length > 0 &&
        !folders.some(f => normalizedWorkspace.startsWith(resolve(f)))
      ) {
        continue
      }
      results.push({
        name: parsed.ideName ?? 'VS Code',
        port,
        workspaceFolders: folders,
        url: `ws://127.0.0.1:${port}`,
        authToken: parsed.authToken,
        pid: parsed.pid,
      })
    } catch {
      // Skip unreadable lockfile
    }
  }
  return results
}

export type IdeBridgeCallbacks = {
  onSelectionChanged?: (selection: IdeSelectionEvent) => void
  onAtMentioned?: (mention: IdeAtMentionEvent) => void
  onDisconnect?: () => void
}

export class IdeBridgeClient {
  private ws: WebSocket | null = null
  private connected = false
  private nextId = 1
  private pendingCalls = new Map<
    number,
    { resolve: (val: unknown) => void; reject: (err: Error) => void }
  >()

  constructor(
    private readonly info: DetectedIdeInfo,
    private readonly callbacks: IdeBridgeCallbacks = {},
  ) {}

  async connect(): Promise<boolean> {
    const headers: Record<string, string> = {}
    if (this.info.authToken) {
      headers['x-claude-code-ide-authorization'] = this.info.authToken
    }

    const ws = new WebSocket(this.info.url, { headers })
    this.ws = ws

    const ok = await new Promise<boolean>(resolve => {
      ws.once('open', () => {
        this.connected = true
        resolve(true)
      })
      ws.once('error', () => resolve(false))
    })

    if (!ok) {
      return false
    }

    ws.on('message', raw => {
      const msg = jsonParse(raw.toString('utf8')) as Record<string, unknown> | null
      if (!msg || typeof msg !== 'object') return

      if (typeof msg['id'] === 'number' && ('result' in msg || 'error' in msg)) {
        const pending = this.pendingCalls.get(msg['id'])
        if (pending) {
          this.pendingCalls.delete(msg['id'])
          if (msg['error']) {
            pending.reject(new Error(jsonStringify(msg['error'])))
          } else {
            pending.resolve(msg['result'])
          }
        }
        return
      }

      const method = msg['method']
      const params = (msg['params'] ?? {}) as Record<string, unknown>
      if (
        method === 'selection_changed' &&
        typeof params['filePath'] === 'string'
      ) {
        this.callbacks.onSelectionChanged?.({
          filePath: params['filePath'],
          text: typeof params['text'] === 'string' ? params['text'] : '',
          startLine:
            typeof params['startLine'] === 'number'
              ? params['startLine']
              : undefined,
          endLine:
            typeof params['endLine'] === 'number'
              ? params['endLine']
              : undefined,
        })
      } else if (
        method === 'at_mentioned' &&
        typeof params['filePath'] === 'string'
      ) {
        this.callbacks.onAtMentioned?.({
          filePath: params['filePath'],
          startLine:
            typeof params['startLine'] === 'number'
              ? params['startLine']
              : undefined,
          endLine:
            typeof params['endLine'] === 'number'
              ? params['endLine']
              : undefined,
        })
      }
    })

    ws.on('close', () => {
      this.connected = false
      for (const [, p] of this.pendingCalls) {
        p.reject(new Error('IDE bridge closed'))
      }
      this.pendingCalls.clear()
      this.callbacks.onDisconnect?.()
    })

    return true
  }

  isConnected(): boolean {
    return this.connected && this.ws?.readyState === WebSocket.OPEN
  }

  async callRpc(
    method: string,
    params: Record<string, unknown> = {},
  ): Promise<unknown> {
    if (!this.ws || !this.isConnected()) {
      throw new Error('IDE bridge is not connected')
    }
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      this.pendingCalls.set(id, { resolve, reject })
      this.ws!.send(
        jsonStringify({
          jsonrpc: '2.0',
          id,
          method,
          params,
        }),
      )
    })
  }

  async openDiff(args: {
    oldFilePath: string
    newFilePath: string
    newFileContents: string
    tabName?: string
  }): Promise<unknown> {
    return this.callRpc('openDiff', {
      old_file_path: args.oldFilePath,
      new_file_path: args.newFilePath,
      new_file_contents: args.newFileContents,
      tab_name: args.tabName ?? args.newFilePath,
    })
  }

  async closeAllDiffTabs(): Promise<unknown> {
    return this.callRpc('closeAllDiffTabs', {})
  }

  disconnect(): void {
    this.connected = false
    if (this.ws) {
      this.ws.close()
      this.ws = null
    }
  }
}
