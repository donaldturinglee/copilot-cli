import WebSocket from 'ws'
import type { SDKControlResponse } from '../entrypoints/sdk/control_types.js'
import { logForDebugging } from '../utilities/debug.js'
import { jsonParse, jsonStringify } from '../utilities/slow_operations.js'
import { getClaudeCodeUserAgent } from '../utilities/user_agent.js'
import type { RemoteInboundMessage } from './sdk_message_adapter.js'

const RECONNECT_DELAY_MS = 2000
const MAX_RECONNECT_ATTEMPTS = 5
const PING_INTERVAL_MS = 30_000

/**
 * Close codes indicating permanent auth/session rejection — do NOT retry.
 */
export const PERMANENT_CLOSE_CODES: ReadonlySet<number> = new Set([4003, 1008])

/**
 * Close code 4001 indicates session not found or currently compacting — retry
 * up to 3 times before giving up.
 */
export const SESSION_NOT_FOUND_CODE = 4001
export const MAX_SESSION_NOT_FOUND_RETRIES = 3

type ConnectionState = 'connecting' | 'connected' | 'reconnecting' | 'closed'

export type SessionsWebSocketCallbacks = {
  onMessage: (message: RemoteInboundMessage) => void
  onConnect?: () => void
  onDisconnect?: () => void
  onError?: (error: Error) => void
}

export type WebSocketLike = {
  readyState: number
  send(data: string): void
  ping?(): void
  close(code?: number, reason?: string): void
  on(event: string, listener: (...args: unknown[]) => void): void
  removeAllListeners(): void
}

export type SessionsWebSocketOptions = {
  wsUrlResolver?: (sessionId: string) => string
  wsFactory?: (
    url: string,
    options: { headers: Record<string, string> },
  ) => WebSocketLike
  reconnectDelayMs?: number
  pingIntervalMs?: number
}

function defaultWsUrlForSession(sessionId: string): string {
  const baseOverride = process.env.COPILOT_CLI_SESSIONS_WS_BASE_URL
  if (baseOverride) {
    const trimmed = baseOverride.replace(/\/+$/, '')
    return `${trimmed}/v1/sessions/ws/${encodeURIComponent(sessionId)}/subscribe`
  }
  const apiBase =
    process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com'
  const parsed = new URL(apiBase)
  const wsProto = parsed.protocol === 'http:' ? 'ws:' : 'wss:'
  return `${wsProto}//${parsed.host}/v1/sessions/ws/${encodeURIComponent(sessionId)}/subscribe`
}

export class SessionsWebSocket {
  private ws: WebSocketLike | null = null
  private state: ConnectionState = 'closed'
  private reconnectAttempts = 0
  private sessionNotFoundRetries = 0
  private pingInterval: ReturnType<typeof setInterval> | null = null
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null

  private readonly sessionId: string
  private readonly orgUuid: string
  private accessToken: string
  private readonly callbacks: SessionsWebSocketCallbacks
  private readonly wsUrlResolver: (sessionId: string) => string
  private readonly wsFactory: (
    url: string,
    options: { headers: Record<string, string> },
  ) => WebSocketLike
  private readonly reconnectDelayMs: number
  private readonly pingIntervalMs: number

  constructor(
    sessionId: string,
    orgUuid: string,
    accessToken: string,
    callbacks: SessionsWebSocketCallbacks,
    options?: SessionsWebSocketOptions,
  ) {
    this.sessionId = sessionId
    this.orgUuid = orgUuid
    this.accessToken = accessToken
    this.callbacks = callbacks
    this.wsUrlResolver = options?.wsUrlResolver ?? defaultWsUrlForSession
    this.wsFactory =
      options?.wsFactory ??
      ((url, opts) => new WebSocket(url, opts) as unknown as WebSocketLike)
    this.reconnectDelayMs = options?.reconnectDelayMs ?? RECONNECT_DELAY_MS
    this.pingIntervalMs = options?.pingIntervalMs ?? PING_INTERVAL_MS
  }

  async connect(): Promise<void> {
    if (this.state === 'connecting' || this.state === 'connected') {
      return
    }
    this.state = 'connecting'
    const url = `${this.wsUrlResolver(this.sessionId)}?organization_uuid=${encodeURIComponent(this.orgUuid)}`
    logForDebugging(`[SessionsWebSocket] Connecting to ${url}`)

    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.accessToken}`,
      'anthropic-version': '2023-06-01',
      'User-Agent': getClaudeCodeUserAgent(),
    }

    this.ws = this.wsFactory(url, { headers })

    this.ws.on('open', () => {
      logForDebugging(
        `[SessionsWebSocket] Connected for session ${this.sessionId}`,
      )
      this.state = 'connected'
      this.reconnectAttempts = 0
      this.sessionNotFoundRetries = 0
      this.startPingInterval()
      this.callbacks.onConnect?.()
    })

    this.ws.on('message', (raw: unknown) => {
      const text =
        typeof raw === 'string'
          ? raw
          : Buffer.isBuffer(raw)
            ? raw.toString('utf-8')
            : String(raw)
      this.handleRawMessage(text)
    })

    this.ws.on('error', (err: unknown) => {
      const error = err instanceof Error ? err : new Error(String(err))
      logForDebugging(`[SessionsWebSocket] Error: ${error.message}`, {
        level: 'error',
      })
      this.callbacks.onError?.(error)
    })

    this.ws.on('close', (codeArg: unknown, reasonArg: unknown) => {
      const code = typeof codeArg === 'number' ? codeArg : 1006
      const reason =
        typeof reasonArg === 'string'
          ? reasonArg
          : Buffer.isBuffer(reasonArg)
            ? reasonArg.toString('utf-8')
            : ''
      logForDebugging(
        `[SessionsWebSocket] Closed code=${code} reason=${reason}`,
      )
      this.stopPingInterval()
      if (this.state === 'closed') {
        return
      }
      this.handleClose(code)
    })
  }

  private handleRawMessage(raw: string): void {
    const lines = raw.split('\n').filter(line => line.trim().length > 0)
    for (const line of lines) {
      try {
        const parsed = jsonParse(line) as RemoteInboundMessage
        this.callbacks.onMessage(parsed)
      } catch (err) {
        logForDebugging(
          `[SessionsWebSocket] Failed to parse message: ${String(err)}`,
        )
      }
    }
  }

  private handleClose(code: number): void {
    if (PERMANENT_CLOSE_CODES.has(code)) {
      this.state = 'closed'
      this.callbacks.onError?.(
        new Error(
          `WebSocket permanently rejected (close code ${code}): unauthorized or forbidden`,
        ),
      )
      this.callbacks.onDisconnect?.()
      return
    }

    if (code === SESSION_NOT_FOUND_CODE) {
      this.sessionNotFoundRetries += 1
      if (this.sessionNotFoundRetries > MAX_SESSION_NOT_FOUND_RETRIES) {
        this.state = 'closed'
        this.callbacks.onError?.(
          new Error(
            `Session ${this.sessionId} not found after ${MAX_SESSION_NOT_FOUND_RETRIES} compaction retries (code 4001)`,
          ),
        )
        this.callbacks.onDisconnect?.()
        return
      }
      this.scheduleReconnect(
        this.reconnectDelayMs * this.sessionNotFoundRetries,
      )
      return
    }

    if (this.reconnectAttempts < MAX_RECONNECT_ATTEMPTS) {
      this.reconnectAttempts += 1
      const delay =
        this.reconnectDelayMs * Math.pow(2, this.reconnectAttempts - 1)
      this.scheduleReconnect(delay)
    } else {
      this.state = 'closed'
      this.callbacks.onDisconnect?.()
    }
  }

  private scheduleReconnect(delayMs: number): void {
    this.state = 'reconnecting'
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      if (this.state === 'reconnecting') {
        void this.connect()
      }
    }, delayMs)
  }

  private startPingInterval(): void {
    this.stopPingInterval()
    if (this.pingIntervalMs <= 0) return
    this.pingInterval = setInterval(() => {
      if (this.ws && this.state === 'connected') {
        try {
          this.ws.ping?.()
        } catch {
          // Ignore transient ping failure
        }
      }
    }, this.pingIntervalMs)
    this.pingInterval.unref?.()
  }

  private stopPingInterval(): void {
    if (this.pingInterval) {
      clearInterval(this.pingInterval)
      this.pingInterval = null
    }
  }

  sendControlResponse(response: SDKControlResponse): void {
    if (!this.ws || this.state !== 'connected') {
      logForDebugging('[SessionsWebSocket] Cannot send control_response: not connected', {
        level: 'error',
      })
      return
    }
    this.ws.send(jsonStringify(response) + '\n')
  }

  sendControlRequest(request: {
    type: 'interrupt' | 'set_permission_mode'
    mode?: string
  }): void {
    if (!this.ws || this.state !== 'connected') {
      return
    }
    const controlMessage = {
      type: 'control_request',
      request_id: crypto.randomUUID(),
      request: {
        subtype: request.type,
        ...(request.mode ? { mode: request.mode } : {}),
      },
    }
    this.ws.send(jsonStringify(controlMessage) + '\n')
  }

  isConnected(): boolean {
    return this.state === 'connected'
  }

  getState(): ConnectionState {
    return this.state
  }

  getSessionNotFoundRetryCount(): number {
    return this.sessionNotFoundRetries
  }

  updateAccessToken(token: string): void {
    this.accessToken = token
  }

  close(): void {
    this.state = 'closed'
    this.stopPingInterval()
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    if (this.ws) {
      this.ws.removeAllListeners()
      this.ws.close()
      this.ws = null
    }
  }
}
