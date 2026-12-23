/**
 * HTTP + WebSocket DirectConnect Server and SSH / Open CLI handlers
 * (`copilot server`, `copilot ssh`, `copilot open`).
 *
 * Compatible with `DirectConnectSessionManager` and `createDirectConnectSession`.
 */

import { execa } from 'execa'
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'http'
import type { AddressInfo } from 'net'
import type { Duplex } from 'stream'
import WebSocket, { WebSocketServer } from 'ws'
import { setDirectConnectServerUrl } from '../../bootstrap/state.js'
import type {
  SDKControlRequest,
  SDKControlResponse,
} from '../../entrypoints/sdk/control_types.js'
import type {
  SDKAssistantMessage,
  SDKResultError,
  SDKResultSuccess,
  SDKUserMessage,
} from '../../entrypoints/sdk/core_types.js'
import {
  createDirectConnectSession,
  createDirectConnectWsUrl,
} from '../../server/create_direct_connect_session.js'
import { DirectConnectSessionManager } from '../../server/direct_connect_manager.js'
import { randomUUID } from '../../utilities/crypto.js'
import { errorMessage } from '../../utilities/errors.js'
import { jsonParse, jsonStringify } from '../../utilities/slow_operations.js'

export interface DirectConnectServerOptions {
  host?: string
  port?: number
  authToken?: string
  cwd?: string
  onPrompt?: (sessionId: string, text: string) => Promise<string>
}

export interface DirectConnectServerHandle {
  host: string
  port: number
  url: string
  wsBaseUrl: string
  close: () => Promise<void>
}

interface ServerSessionRecord {
  sessionId: string
  workDir: string
  model?: string
  clients: Set<WebSocket>
  interrupted: boolean
}

function isAuthorized(req: IncomingMessage, authToken?: string): boolean {
  if (!authToken) {
    return true
  }
  const header = req.headers['authorization']
  if (typeof header !== 'string') {
    return false
  }
  return header === `Bearer ${authToken}`
}

async function readJsonBody(
  req: IncomingMessage,
): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let totalBytes = 0
  const maxBytes = 1024 * 1024

  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer)
    totalBytes += buf.length
    if (totalBytes > maxBytes) {
      throw new Error('Request body too large')
    }
    chunks.push(buf)
  }

  if (chunks.length === 0) {
    return {}
  }
  const raw = Buffer.concat(chunks).toString('utf-8').trim()
  if (!raw) {
    return {}
  }
  const parsed = jsonParse(raw)
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    return parsed as Record<string, unknown>
  }
  return {}
}

function sendJson(
  res: ServerResponse,
  statusCode: number,
  body: Record<string, unknown>,
): void {
  const payload = jsonStringify(body)
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
  })
  res.end(payload)
}

function extractUserText(msg: SDKUserMessage): string {
  const content = msg.message?.content
  if (typeof content === 'string') {
    return content
  }
  if (Array.isArray(content)) {
    return content
      .map(block => {
        if (
          block &&
          typeof block === 'object' &&
          'type' in block &&
          block.type === 'text' &&
          'text' in block &&
          typeof block.text === 'string'
        ) {
          return block.text
        }
        return ''
      })
      .filter(Boolean)
      .join('\n')
  }
  return ''
}

function sendNdjsonFrame(ws: WebSocket, frame: unknown): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(`${jsonStringify(frame)}\n`)
  }
}

function buildAssistantFrame(
  sessionId: string,
  promptText: string,
  replyText: string,
): SDKAssistantMessage {
  return {
    type: 'assistant',
    uuid: randomUUID(),
    session_id: sessionId,
    parent_tool_use_id: null,
    message: {
      id: `msg_${randomUUID().replace(/-/g, '')}`,
      type: 'message',
      role: 'assistant',
      model: 'claude-sonnet-4-6',
      content: [
        {
          type: 'text',
          text: replyText,
          citations: null,
        },
      ],
      stop_reason: 'end_turn',
      stop_sequence: null,
      usage: {
        input_tokens: promptText.length,
        output_tokens: replyText.length,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
        server_tool_use: null,
        service_tier: 'standard',
      },
    },
  }
}

function buildResultSuccessFrame(
  sessionId: string,
  promptText: string,
  replyText: string,
  durationMs: number,
): SDKResultSuccess {
  return {
    type: 'result',
    subtype: 'success',
    duration_ms: durationMs,
    duration_api_ms: durationMs,
    is_error: false,
    num_turns: 1,
    result: replyText,
    stop_reason: 'end_turn',
    total_cost_usd: 0,
    usage: {
      input_tokens: promptText.length,
      output_tokens: replyText.length,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
      server_tool_use: {
        web_search_requests: 0,
      },
      service_tier: 'standard',
    },
    modelUsage: {},
    permission_denials: [],
    uuid: randomUUID(),
    session_id: sessionId,
  }
}

function buildResultErrorFrame(
  sessionId: string,
  errMsg: string,
  durationMs: number,
): SDKResultError {
  return {
    type: 'result',
    subtype: 'error_during_execution',
    duration_ms: durationMs,
    duration_api_ms: durationMs,
    is_error: true,
    num_turns: 1,
    stop_reason: null,
    total_cost_usd: 0,
    usage: {
      input_tokens: 0,
      output_tokens: 0,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
      server_tool_use: {
        web_search_requests: 0,
      },
      service_tier: 'standard',
    },
    modelUsage: {},
    permission_denials: [],
    errors: [errMsg],
    uuid: randomUUID(),
    session_id: sessionId,
  }
}

function formatHostForUrl(host: string): string {
  if (host.includes(':') && !host.startsWith('[')) {
    return `[${host}]`
  }
  return host
}

export async function startDirectConnectServer(
  opts?: DirectConnectServerOptions,
): Promise<DirectConnectServerHandle> {
  const requestedHost = opts?.host ?? '127.0.0.1'
  const requestedPort = opts?.port ?? 0
  const defaultCwd = opts?.cwd ?? process.cwd()
  const sessions = new Map<string, ServerSessionRecord>()

  const wss = new WebSocketServer({ noServer: true })
  let boundHost = requestedHost
  let boundPort = requestedPort
  let wsBaseUrl = ''

  function getOrCreateSession(
    sessionId: string,
    workDir?: string,
    model?: string,
  ): ServerSessionRecord {
    let record = sessions.get(sessionId)
    if (!record) {
      record = {
        sessionId,
        workDir: workDir ?? defaultCwd,
        model,
        clients: new Set(),
        interrupted: false,
      }
      sessions.set(sessionId, record)
    }
    return record
  }

  const httpServer = createServer(async (req, res) => {
    try {
      const parsedUrl = new URL(
        req.url ?? '/',
        `http://${req.headers.host ?? 'localhost'}`,
      )
      const pathname = parsedUrl.pathname

      if (req.method === 'GET' && pathname === '/health') {
        sendJson(res, 200, {
          ok: true,
          sessions: sessions.size,
        })
        return
      }

      if (req.method === 'POST' && pathname === '/sessions') {
        if (!isAuthorized(req, opts?.authToken)) {
          sendJson(res, 401, { error: 'Unauthorized' })
          return
        }
        const body = await readJsonBody(req)
        const sessionId = randomUUID()
        const workDir =
          typeof body.work_dir === 'string' && body.work_dir.trim()
            ? body.work_dir
            : defaultCwd
        const model =
          typeof body.model === 'string' && body.model.trim()
            ? body.model
            : undefined
        getOrCreateSession(sessionId, workDir, model)

        const wsUrl = `${wsBaseUrl}/ws/${encodeURIComponent(sessionId)}`
        sendJson(res, 200, {
          session_id: sessionId,
          ws_url: wsUrl,
          work_dir: workDir,
        })
        return
      }

      sendJson(res, 404, { error: 'Not found' })
    } catch (err) {
      sendJson(res, 400, { error: errorMessage(err) })
    }
  })

  httpServer.on(
    'upgrade',
    (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      if (!isAuthorized(req, opts?.authToken)) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n')
        socket.destroy()
        return
      }

      const parsedUrl = new URL(
        req.url ?? '/',
        `http://${req.headers.host ?? 'localhost'}`,
      )
      const match = /^\/ws\/([^/]+)$/.exec(parsedUrl.pathname)
      if (!match?.[1]) {
        socket.write('HTTP/1.1 404 Not Found\r\n\r\n')
        socket.destroy()
        return
      }

      const sessionId = decodeURIComponent(match[1])
      const session = getOrCreateSession(sessionId)

      wss.handleUpgrade(req, socket, head, ws => {
        session.clients.add(ws)
        ws.on('close', () => {
          session.clients.delete(ws)
        })

        ws.on('message', async (rawData: WebSocket.RawData) => {
          const text =
            typeof rawData === 'string'
              ? rawData
              : Buffer.isBuffer(rawData)
                ? rawData.toString('utf-8')
                : Array.isArray(rawData)
                  ? Buffer.concat(rawData).toString('utf-8')
                  : Buffer.from(rawData).toString('utf-8')

          for (const line of text.split('\n')) {
            const trimmed = line.trim()
            if (!trimmed) continue

            let frame: Record<string, unknown>
            try {
              const parsed = jsonParse(trimmed)
              if (!parsed || typeof parsed !== 'object') continue
              frame = parsed as Record<string, unknown>
            } catch {
              continue
            }

            if (frame.type === 'control_request') {
              const ctrlReq = frame as unknown as SDKControlRequest
              const reqId = ctrlReq.request_id
              const subtype = ctrlReq.request?.subtype
              if (subtype === 'interrupt') {
                session.interrupted = true
                const response: SDKControlResponse = {
                  type: 'control_response',
                  response: {
                    subtype: 'success',
                    request_id: reqId,
                    response: { interrupted: true },
                  },
                }
                sendNdjsonFrame(ws, response)
              } else {
                const response: SDKControlResponse = {
                  type: 'control_response',
                  response: {
                    subtype: 'error',
                    request_id: reqId,
                    error: `Unsupported control_request subtype: ${String(subtype)}`,
                  },
                }
                sendNdjsonFrame(ws, response)
              }
              continue
            }

            if (frame.type === 'keep_alive') {
              sendNdjsonFrame(ws, { type: 'keep_alive' })
              continue
            }

            if (frame.type === 'user') {
              session.interrupted = false
              const userMsg = frame as unknown as SDKUserMessage
              const promptText = extractUserText(userMsg)
              const startedAt = Date.now()
              try {
                const replyText = opts?.onPrompt
                  ? await opts.onPrompt(session.sessionId, promptText)
                  : `Echo: ${promptText}`
                const durationMs = Math.max(0, Date.now() - startedAt)

                if (session.interrupted) {
                  session.interrupted = false
                  sendNdjsonFrame(
                    ws,
                    buildResultErrorFrame(
                      session.sessionId,
                      'Request interrupted by client',
                      durationMs,
                    ),
                  )
                  continue
                }

                const assistantFrame = buildAssistantFrame(
                  session.sessionId,
                  promptText,
                  replyText,
                )
                const resultFrame = buildResultSuccessFrame(
                  session.sessionId,
                  promptText,
                  replyText,
                  durationMs,
                )
                for (const client of session.clients) {
                  sendNdjsonFrame(client, assistantFrame)
                  sendNdjsonFrame(client, resultFrame)
                }
              } catch (err) {
                const durationMs = Math.max(0, Date.now() - startedAt)
                sendNdjsonFrame(
                  ws,
                  buildResultErrorFrame(
                    session.sessionId,
                    errorMessage(err),
                    durationMs,
                  ),
                )
              }
            }
          }
        })
      })
    },
  )

  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error): void => {
      httpServer.off('listening', onListening)
      reject(err)
    }
    const onListening = (): void => {
      httpServer.off('error', onError)
      resolve()
    }
    httpServer.once('error', onError)
    httpServer.once('listening', onListening)
    httpServer.listen(requestedPort, requestedHost)
  })

  const address = httpServer.address() as AddressInfo | null
  if (!address || typeof address === 'string') {
    throw new Error('Failed to resolve bound DirectConnect server address')
  }

  boundHost =
    requestedHost === '0.0.0.0' || requestedHost === '::'
      ? '127.0.0.1'
      : address.address || requestedHost
  boundPort = address.port
  const formattedHost = formatHostForUrl(boundHost)
  const url = `http://${formattedHost}:${boundPort}`
  wsBaseUrl = `ws://${formattedHost}:${boundPort}`

  let closed = false
  const close = async (): Promise<void> => {
    if (closed) return
    closed = true
    for (const client of wss.clients) {
      try {
        client.terminate()
      } catch {
        // Ignore termination errors during shutdown
      }
    }
    await new Promise<void>(resolve => {
      wss.close(() => resolve())
    })
    await new Promise<void>((resolve, reject) => {
      httpServer.close(err => {
        if (err) reject(err)
        else resolve()
      })
    })
  }

  return {
    host: boundHost,
    port: boundPort,
    url,
    wsBaseUrl,
    close,
  }
}

export async function serverStartHandler(opts?: {
  host?: string
  port?: number
  authToken?: string
  cwd?: string
  signal?: AbortSignal
}): Promise<void> {
  const handle = await startDirectConnectServer({
    host: opts?.host ?? '127.0.0.1',
    port: opts?.port ?? 8787,
    authToken: opts?.authToken,
    cwd: opts?.cwd,
  })
  setDirectConnectServerUrl(handle.url)
  process.stdout.write(
    `Copilot DirectConnect server listening on ${handle.url} (${handle.wsBaseUrl})\n`,
  )

  await new Promise<void>(resolve => {
    let settled = false
    const finish = (): void => {
      if (settled) return
      settled = true
      process.off('SIGINT', finish)
      process.off('SIGTERM', finish)
      resolve()
    }

    if (opts?.signal) {
      if (opts.signal.aborted) {
        finish()
        return
      }
      opts.signal.addEventListener('abort', finish, { once: true })
    }
    process.once('SIGINT', finish)
    process.once('SIGTERM', finish)
  })

  await handle.close()
}

export interface SshRemoteOptions {
  port?: number
  identityFile?: string
  remoteBin?: string
}

function quotePosixSingle(arg: string): string {
  return `'${arg.replace(/'/g, `'\\''`)}'`
}

function formatDisplayArg(arg: string): string {
  return /[\s"'\\]/.test(arg) ? JSON.stringify(arg) : arg
}

export function buildSshRemoteCommand(
  host: string,
  dir?: string,
  opts?: SshRemoteOptions,
): { command: string; args: string[] } {
  const trimmedHost = host.trim()
  if (!trimmedHost) {
    throw new Error('SSH host must not be empty.')
  }
  if (trimmedHost.startsWith('-')) {
    throw new Error(`Invalid SSH host "${trimmedHost}": must not start with "-".`)
  }

  const args: string[] = ['-t']
  if (opts?.port !== undefined) {
    if (!Number.isInteger(opts.port) || opts.port <= 0 || opts.port > 65535) {
      throw new Error(`Invalid SSH port: ${opts.port}`)
    }
    args.push('-p', String(opts.port))
  }
  if (opts?.identityFile && opts.identityFile.trim()) {
    args.push('-i', opts.identityFile.trim())
  }

  args.push(trimmedHost)

  const remoteBin = opts?.remoteBin?.trim() || 'copilot'
  const trimmedDir = dir?.trim()
  if (trimmedDir) {
    args.push(`cd ${quotePosixSingle(trimmedDir)} && ${remoteBin}`)
  } else {
    args.push(remoteBin)
  }

  return {
    command: 'ssh',
    args,
  }
}

export async function serverSshHandler(
  host: string,
  dir?: string,
  opts?: {
    port?: number
    identityFile?: string
    remoteBin?: string
    dryRun?: boolean
  },
): Promise<string> {
  const { command, args } = buildSshRemoteCommand(host, dir, opts)
  const displayCommand = [command, ...args.map(formatDisplayArg)].join(' ')

  if (opts?.dryRun) {
    process.stdout.write(`${displayCommand}\n`)
    return displayCommand
  }

  await execa(command, args, { stdio: 'inherit' })
  return displayCommand
}

export interface ParsedDirectConnectUrl {
  serverUrl: string
  sessionId?: string
}

export function parseDirectConnectUrl(rawUrl: string): ParsedDirectConnectUrl {
  const trimmed = rawUrl.trim()
  if (!trimmed) {
    throw new Error('DirectConnect URL must not be empty.')
  }

  let normalizedForParse: string
  if (trimmed.startsWith('cc://')) {
    normalizedForParse = `http://${trimmed.slice('cc://'.length)}`
  } else if (trimmed.startsWith('ws://')) {
    normalizedForParse = `http://${trimmed.slice('ws://'.length)}`
  } else if (trimmed.startsWith('wss://')) {
    normalizedForParse = `https://${trimmed.slice('wss://'.length)}`
  } else if (
    trimmed.startsWith('http://') ||
    trimmed.startsWith('https://')
  ) {
    normalizedForParse = trimmed
  } else {
    throw new Error(
      `Unsupported DirectConnect URL scheme in "${rawUrl}". Expected cc://, ws://, wss://, http://, or https://.`,
    )
  }

  let parsed: URL
  try {
    parsed = new URL(normalizedForParse)
  } catch {
    throw new Error(`Invalid DirectConnect URL: "${rawUrl}".`)
  }

  if (!parsed.host) {
    throw new Error(`DirectConnect URL is missing host: "${rawUrl}".`)
  }

  const serverUrl = `${parsed.protocol}//${parsed.host}`
  const segments = parsed.pathname
    .split('/')
    .filter(Boolean)
    .map(seg => decodeURIComponent(seg))

  let sessionId: string | undefined
  if (segments.length > 0) {
    if (segments[0] === 'ws' || segments[0] === 'sessions') {
      sessionId = segments[1] || undefined
    } else {
      sessionId = segments[0]
    }
  }

  return {
    serverUrl,
    ...(sessionId ? { sessionId } : {}),
  }
}

export async function serverOpenHandler(
  ccUrl: string,
  opts?: { authToken?: string; prompt?: string },
): Promise<{ sessionId: string; wsUrl: string }> {
  const parsed = parseDirectConnectUrl(ccUrl)
  let sessionId: string
  let wsUrl: string

  if (parsed.sessionId) {
    sessionId = parsed.sessionId
    wsUrl = createDirectConnectWsUrl(parsed.serverUrl, sessionId)
  } else {
    const created = await createDirectConnectSession({
      serverUrl: parsed.serverUrl,
      authToken: opts?.authToken,
    })
    sessionId = created.sessionId
    wsUrl = created.wsUrl
  }

  setDirectConnectServerUrl(parsed.serverUrl)

  if (opts?.prompt) {
    const promptText = opts.prompt
    await new Promise<void>((resolve, reject) => {
      const manager = new DirectConnectSessionManager(
        {
          serverUrl: parsed.serverUrl,
          authToken: opts.authToken,
          sessionId,
        },
        wsUrl,
        {
          onConnected: () => {
            void manager.sendMessage(promptText)
          },
          onMessage: message => {
            if (message.type === 'assistant') {
              for (const block of message.message.content) {
                if (block.type === 'text') {
                  process.stdout.write(`${block.text}\n`)
                }
              }
            }
          },
          onPermissionRequest: (_req, requestId) => {
            manager.respondToPermissionRequest(requestId, {
              behavior: 'deny',
              message: 'Non-interactive DirectConnect open session',
              decisionReason: {
                type: 'other',
                reason: 'non-interactive-direct-connect',
              },
            })
          },
          onResult: () => {
            manager.disconnect()
            resolve()
          },
          onError: err => {
            manager.disconnect()
            reject(err)
          },
        },
      )
      manager.connect()
    })
  } else {
    process.stdout.write(
      `Connected to DirectConnect session ${sessionId} (${wsUrl})\n`,
    )
  }

  return { sessionId, wsUrl }
}
