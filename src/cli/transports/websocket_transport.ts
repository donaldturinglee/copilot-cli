import type WsWebSocket from 'ws'
import type { StdoutMessage } from '../../entrypoints/sdk/control_types.js'
import { logEvent } from '../../services/analytics/index.js'
import { CircularBuffer } from '../../utilities/circular_buffer.js'
import { logForDebugging } from '../../utilities/debug.js'
import { logForDiagnosticsNoPII } from '../../utilities/diag_logs.js'
import { isEnvTruthy } from '../../utilities/env_utils.js'
import { getWebSocketTlsOptions } from '../../utilities/mtls.js'
import {
  getWebSocketProxyAgent,
  getWebSocketProxyUrl,
} from '../../utilities/proxy.js'
import {
  registerSessionActivityCallback,
  unregisterSessionActivityCallback,
} from '../../utilities/session_activity.js'
import { jsonStringify } from '../../utilities/slow_operations.js'
import type { Transport } from './transport.js'

const KEEP_ALIVE_FRAME = '{"type":"keep_alive"}\n'

export const DEFAULT_MAX_BUFFER_SIZE = 1000
const DEFAULT_BASE_RECONNECT_DELAY = 1000
const DEFAULT_MAX_RECONNECT_DELAY = 30_000
const DEFAULT_RECONNECT_GIVE_UP_MS = 600_000
const DEFAULT_PING_INTERVAL = 10_000
const DEFAULT_KEEPALIVE_INTERVAL = 300_000

export const SLEEP_DETECTION_THRESHOLD_MS = DEFAULT_MAX_RECONNECT_DELAY * 2

export const PERMANENT_CLOSE_CODES = new Set([1002, 4001, 4003])

export type WebSocketLike = {
  close(): void
  send(data: string): void
  ping?(): void
  addEventListener?: (type: string, listener: (...args: unknown[]) => void) => void
  removeEventListener?: (type: string, listener: (...args: unknown[]) => void) => void
  on?: (event: string, listener: (...args: unknown[]) => void) => void
  off?: (event: string, listener: (...args: unknown[]) => void) => void
  upgradeReq?: { headers?: Record<string, string> }
}

export type WebSocketFactory = (
  url: string,
  headers: Record<string, string>,
) => WebSocketLike | Promise<WebSocketLike>

export type WebSocketTransportOptions = {
  autoReconnect?: boolean
  isBridge?: boolean
  baseReconnectDelayMs?: number
  maxReconnectDelayMs?: number
  reconnectGiveUpMs?: number
  now?: () => number
  wsFactory?: WebSocketFactory
}

type WebSocketTransportState =
  | 'idle'
  | 'connected'
  | 'reconnecting'
  | 'closing'
  | 'closed'

export class WebSocketTransport implements Transport {
  private ws: WebSocketLike | null = null
  private lastSentId: string | null = null
  protected url: URL
  protected state: WebSocketTransportState = 'idle'
  protected onData?: (data: string) => void
  private onCloseCallback?: (closeCode?: number) => void
  private onConnectCallback?: () => void
  private headers: Record<string, string>
  private sessionId?: string
  private autoReconnect: boolean
  private isBridge: boolean
  private readonly baseReconnectDelayMs: number
  private readonly maxReconnectDelayMs: number
  private readonly reconnectGiveUpMs: number
  private readonly now: () => number
  private readonly wsFactory?: WebSocketFactory

  private reconnectAttempts = 0
  private reconnectStartTime: number | null = null
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private lastReconnectAttemptTime: number | null = null
  private lastActivityTime = 0

  private pingInterval: ReturnType<typeof setInterval> | null = null
  private pongReceived = true
  private keepAliveInterval: ReturnType<typeof setInterval> | null = null

  private messageBuffer: CircularBuffer<StdoutMessage>
  private isBunWs = false
  private connectStartTime = 0
  private refreshHeaders?: () => Record<string, string>

  constructor(
    url: URL,
    headers: Record<string, string> = {},
    sessionId?: string,
    refreshHeaders?: () => Record<string, string>,
    options?: WebSocketTransportOptions,
  ) {
    this.url = url
    this.headers = { ...headers }
    this.sessionId = sessionId
    this.refreshHeaders = refreshHeaders
    this.autoReconnect = options?.autoReconnect ?? true
    this.isBridge = options?.isBridge ?? false
    this.baseReconnectDelayMs =
      options?.baseReconnectDelayMs ?? DEFAULT_BASE_RECONNECT_DELAY
    this.maxReconnectDelayMs =
      options?.maxReconnectDelayMs ?? DEFAULT_MAX_RECONNECT_DELAY
    this.reconnectGiveUpMs =
      options?.reconnectGiveUpMs ?? DEFAULT_RECONNECT_GIVE_UP_MS
    this.now = options?.now ?? Date.now
    this.wsFactory = options?.wsFactory
    this.messageBuffer = new CircularBuffer(DEFAULT_MAX_BUFFER_SIZE)
  }

  public async connect(): Promise<void> {
    if (this.state !== 'idle' && this.state !== 'reconnecting') {
      logForDebugging(
        `WebSocketTransport: Cannot connect, current state is ${this.state}`,
        { level: 'error' },
      )
      return
    }
    this.state = 'reconnecting'
    this.connectStartTime = this.now()

    const headers = { ...this.headers }
    if (this.lastSentId) {
      headers['X-Last-Request-Id'] = this.lastSentId
    }

    if (this.wsFactory) {
      const ws = await this.wsFactory(this.url.href, headers)
      this.ws = ws
      if (ws.on) {
        this.isBunWs = false
        ws.on('open', this.onNodeOpen as (...args: unknown[]) => void)
        ws.on('message', this.onNodeMessage as (...args: unknown[]) => void)
        ws.on('error', this.onNodeError as (...args: unknown[]) => void)
        ws.on('close', this.onNodeClose as (...args: unknown[]) => void)
        ws.on('pong', this.onPong)
      } else if (ws.addEventListener) {
        this.isBunWs = true
        ws.addEventListener('open', this.onBunOpen)
        ws.addEventListener('message', this.onBunMessage as (...args: unknown[]) => void)
        ws.addEventListener('error', this.onBunError)
        ws.addEventListener('close', this.onBunClose as (...args: unknown[]) => void)
        ws.addEventListener('pong', this.onPong)
      }
      return
    }

    if (typeof Bun !== 'undefined') {
      const ws = new globalThis.WebSocket(this.url.href, {
        headers,
        proxy: getWebSocketProxyUrl(this.url.href),
        tls: getWebSocketTlsOptions() || undefined,
      } as unknown as string[])
      this.ws = ws as unknown as WebSocketLike
      this.isBunWs = true

      ws.addEventListener('open', this.onBunOpen)
      ws.addEventListener('message', this.onBunMessage)
      ws.addEventListener('error', this.onBunError)
      ws.addEventListener('close', this.onBunClose)
      ws.addEventListener('pong' as 'message', this.onPong)
    } else {
      const { default: WS } = await import('ws')
      const ws = new WS(this.url.href, {
        headers,
        agent: getWebSocketProxyAgent(this.url.href),
        ...getWebSocketTlsOptions(),
      })
      this.ws = ws as unknown as WebSocketLike
      this.isBunWs = false

      ws.on('open', this.onNodeOpen)
      ws.on('message', this.onNodeMessage)
      ws.on('error', this.onNodeError)
      ws.on('close', this.onNodeClose)
      ws.on('pong', this.onPong)
    }
  }

  private onBunOpen = () => {
    this.handleOpenEvent()
    if (this.lastSentId) {
      this.replayBufferedMessages('')
    }
  }

  private onBunMessage = (event: MessageEvent) => {
    const message =
      typeof event.data === 'string' ? event.data : String(event.data)
    this.lastActivityTime = this.now()
    this.onData?.(message)
  }

  private onBunError = () => {
    logForDiagnosticsNoPII('error', 'cli_websocket_connect_error')
  }

  private onBunClose = (event: CloseEvent) => {
    this.handleConnectionError(event.code)
  }

  private onNodeOpen = () => {
    const ws = this.ws
    this.handleOpenEvent()
    if (!ws) return
    const upgradeHeaders = ws.upgradeReq?.headers
    if (upgradeHeaders && 'x-last-request-id' in upgradeHeaders) {
      const serverLastId = upgradeHeaders['x-last-request-id'] ?? ''
      this.replayBufferedMessages(serverLastId)
    } else if (this.lastSentId) {
      this.replayBufferedMessages('')
    }
  }

  private onNodeMessage = (data: Buffer | string) => {
    const message = typeof data === 'string' ? data : data.toString()
    this.lastActivityTime = this.now()
    this.onData?.(message)
  }

  private onNodeError = (err: Error) => {
    logForDebugging(`WebSocketTransport: Error: ${err.message}`, {
      level: 'error',
    })
  }

  private onNodeClose = (code: number) => {
    this.handleConnectionError(code)
  }

  private onPong = () => {
    this.pongReceived = true
  }

  private handleOpenEvent(): void {
    if (this.isBridge && this.reconnectStartTime !== null) {
      logEvent('copilot_ws_transport_reconnected', {
        attempts: this.reconnectAttempts,
        downtimeMs: this.now() - this.reconnectStartTime,
      })
    }

    this.reconnectAttempts = 0
    this.reconnectStartTime = null
    this.lastReconnectAttemptTime = null
    this.lastActivityTime = this.now()
    this.state = 'connected'
    this.onConnectCallback?.()

    this.startPingInterval()
    this.startKeepaliveInterval()

    registerSessionActivityCallback(() => {
      void this.write({ type: 'keep_alive' })
    })
  }

  protected sendLine(line: string): boolean {
    if (!this.ws || this.state !== 'connected') {
      return false
    }
    try {
      this.ws.send(line)
      this.lastActivityTime = this.now()
      return true
    } catch {
      this.handleConnectionError()
      return false
    }
  }

  private removeWsListeners(ws: WebSocketLike): void {
    if (this.isBunWs && ws.removeEventListener) {
      ws.removeEventListener('open', this.onBunOpen)
      ws.removeEventListener('message', this.onBunMessage as (...args: unknown[]) => void)
      ws.removeEventListener('error', this.onBunError)
      ws.removeEventListener('close', this.onBunClose as (...args: unknown[]) => void)
      ws.removeEventListener('pong', this.onPong)
    } else if (ws.off) {
      const nws = ws as unknown as WsWebSocket
      nws.off('open', this.onNodeOpen)
      nws.off('message', this.onNodeMessage)
      nws.off('error', this.onNodeError)
      nws.off('close', this.onNodeClose)
      nws.off('pong', this.onPong)
    }
  }

  protected doDisconnect(): void {
    this.stopPingInterval()
    this.stopKeepaliveInterval()
    unregisterSessionActivityCallback()

    if (this.ws) {
      this.removeWsListeners(this.ws)
      this.ws.close()
      this.ws = null
    }
  }

  private handleConnectionError(closeCode?: number): void {
    this.doDisconnect()
    if (this.state === 'closing' || this.state === 'closed') return

    let headersRefreshed = false
    if (closeCode === 4003 && this.refreshHeaders) {
      const freshHeaders = this.refreshHeaders()
      if (freshHeaders.Authorization !== this.headers.Authorization) {
        Object.assign(this.headers, freshHeaders)
        headersRefreshed = true
      }
    }

    if (
      closeCode != null &&
      PERMANENT_CLOSE_CODES.has(closeCode) &&
      !headersRefreshed
    ) {
      this.state = 'closed'
      this.onCloseCallback?.(closeCode)
      return
    }

    if (!this.autoReconnect) {
      this.state = 'closed'
      this.onCloseCallback?.(closeCode)
      return
    }

    const now = this.now()
    if (!this.reconnectStartTime) {
      this.reconnectStartTime = now
    }

    if (
      this.lastReconnectAttemptTime !== null &&
      now - this.lastReconnectAttemptTime > SLEEP_DETECTION_THRESHOLD_MS
    ) {
      this.reconnectStartTime = now
      this.reconnectAttempts = 0
    }
    this.lastReconnectAttemptTime = now

    const elapsed = now - this.reconnectStartTime
    if (elapsed < this.reconnectGiveUpMs) {
      if (this.reconnectTimer) {
        clearTimeout(this.reconnectTimer)
        this.reconnectTimer = null
      }

      if (!headersRefreshed && this.refreshHeaders) {
        const freshHeaders = this.refreshHeaders()
        Object.assign(this.headers, freshHeaders)
      }

      this.state = 'reconnecting'
      this.reconnectAttempts++

      const baseDelay = Math.min(
        this.baseReconnectDelayMs * Math.pow(2, this.reconnectAttempts - 1),
        this.maxReconnectDelayMs,
      )
      const delay = Math.max(
        0,
        baseDelay + baseDelay * 0.25 * (2 * Math.random() - 1),
      )

      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = null
        void this.connect()
      }, delay)
      this.reconnectTimer.unref?.()
    } else {
      this.state = 'closed'
      this.onCloseCallback?.(closeCode)
    }
  }

  close(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    this.stopPingInterval()
    this.stopKeepaliveInterval()
    unregisterSessionActivityCallback()

    this.state = 'closing'
    this.doDisconnect()
  }

  getBufferedMessages(): StdoutMessage[] {
    return this.messageBuffer.toArray()
  }

  private replayBufferedMessages(lastId: string): void {
    const messages = this.messageBuffer.toArray()
    if (messages.length === 0) return

    let startIndex = 0
    if (lastId) {
      const lastConfirmedIndex = messages.findIndex(
        message => 'uuid' in message && message.uuid === lastId,
      )
      if (lastConfirmedIndex >= 0) {
        startIndex = lastConfirmedIndex + 1
        const remaining = messages.slice(startIndex)
        this.messageBuffer.clear()
        this.messageBuffer.addAll(remaining)
        if (remaining.length === 0) {
          this.lastSentId = null
        }
      }
    }

    const messagesToReplay = messages.slice(startIndex)
    if (messagesToReplay.length === 0) {
      return
    }

    for (const message of messagesToReplay) {
      const line = jsonStringify(message) + '\n'
      const success = this.sendLine(line)
      if (!success) {
        this.handleConnectionError()
        break
      }
    }
  }

  isConnectedStatus(): boolean {
    return this.state === 'connected'
  }

  isClosedStatus(): boolean {
    return this.state === 'closed'
  }

  setOnData(callback: (data: string) => void): void {
    this.onData = callback
  }

  setOnConnect(callback: () => void): void {
    this.onConnectCallback = callback
  }

  setOnClose(callback: (closeCode?: number) => void): void {
    this.onCloseCallback = callback
  }

  getStateLabel(): string {
    return this.state
  }

  getReconnectAttempts(): number {
    return this.reconnectAttempts
  }

  async write(message: StdoutMessage): Promise<void> {
    if ('uuid' in message && typeof message.uuid === 'string') {
      this.messageBuffer.add(message)
      this.lastSentId = message.uuid
    }

    const line = jsonStringify(message) + '\n'
    if (this.state !== 'connected') {
      return
    }
    this.sendLine(line)
  }

  private startPingInterval(): void {
    this.stopPingInterval()
    this.pongReceived = true
    let lastTickTime = this.now()

    this.pingInterval = setInterval(() => {
      if (this.state === 'connected' && this.ws) {
        const now = this.now()
        const gap = now - lastTickTime
        lastTickTime = now

        if (gap > SLEEP_DETECTION_THRESHOLD_MS) {
          this.handleConnectionError()
          return
        }

        if (!this.pongReceived) {
          this.handleConnectionError()
          return
        }

        this.pongReceived = false
        try {
          this.ws.ping?.()
        } catch {
          // Handled on next tick
        }
      }
    }, DEFAULT_PING_INTERVAL)
    this.pingInterval.unref?.()
  }

  private stopPingInterval(): void {
    if (this.pingInterval) {
      clearInterval(this.pingInterval)
      this.pingInterval = null
    }
  }

  private startKeepaliveInterval(): void {
    this.stopKeepaliveInterval()
    if (
      isEnvTruthy(process.env.COPILOT_CLI_REMOTE) ||
      isEnvTruthy(process.env.COPILOT_CLI_REMOTE)
    ) {
      return
    }

    this.keepAliveInterval = setInterval(() => {
      if (this.state === 'connected' && this.ws) {
        try {
          this.ws.send(KEEP_ALIVE_FRAME)
          this.lastActivityTime = this.now()
        } catch {
          // Handled by close/ping
        }
      }
    }, DEFAULT_KEEPALIVE_INTERVAL)
    this.keepAliveInterval.unref?.()
  }

  private stopKeepaliveInterval(): void {
    if (this.keepAliveInterval) {
      clearInterval(this.keepAliveInterval)
      this.keepAliveInterval = null
    }
  }
}
