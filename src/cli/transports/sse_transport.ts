import axios, { type AxiosInstance } from 'axios'
import type { StdoutMessage } from '../../entrypoints/sdk/control_types.js'
import { logForDebugging } from '../../utilities/debug.js'
import { logForDiagnosticsNoPII } from '../../utilities/diag_logs.js'
import { errorMessage } from '../../utilities/errors.js'
import { getSessionIngressAuthHeaders } from '../../utilities/session_ingress_auth.js'
import { sleep } from '../../utilities/sleep.js'
import { jsonParse, jsonStringify } from '../../utilities/slow_operations.js'
import { getClaudeCodeUserAgent } from '../../utilities/user_agent.js'
import type { Transport } from './transport.js'

const RECONNECT_BASE_DELAY_MS = 1000
const RECONNECT_MAX_DELAY_MS = 30_000
const RECONNECT_GIVE_UP_MS = 600_000
const LIVENESS_TIMEOUT_MS = 45_000
const PERMANENT_HTTP_CODES = new Set([401, 403, 404])
const POST_MAX_RETRIES = 10
const POST_BASE_DELAY_MS = 500
const POST_MAX_DELAY_MS = 8000
const STREAM_DECODE_OPTS: TextDecodeOptions = { stream: true }

function alwaysValidStatus(): boolean {
  return true
}

export type SSEFrame = {
  event?: string
  id?: string
  data?: string
}

export function parseSSEFrames(buffer: string): {
  frames: SSEFrame[]
  remaining: string
} {
  const frames: SSEFrame[] = []
  let pos = 0

  let idx: number
  while ((idx = buffer.indexOf('\n\n', pos)) !== -1) {
    const rawFrame = buffer.slice(pos, idx)
    pos = idx + 2

    if (!rawFrame.trim()) continue

    const frame: SSEFrame = {}
    let isComment = false

    for (const line of rawFrame.split('\n')) {
      if (line.startsWith(':')) {
        isComment = true
        continue
      }
      const colonIdx = line.indexOf(':')
      if (colonIdx === -1) continue

      const field = line.slice(0, colonIdx)
      const value =
        line[colonIdx + 1] === ' '
          ? line.slice(colonIdx + 2)
          : line.slice(colonIdx + 1)

      switch (field) {
        case 'event':
          frame.event = value
          break
        case 'id':
          frame.id = value
          break
        case 'data':
          frame.data = frame.data ? frame.data + '\n' + value : value
          break
      }
    }

    if (frame.data || isComment) {
      frames.push(frame)
    }
  }

  return { frames, remaining: buffer.slice(pos) }
}

type SSETransportState =
  | 'idle'
  | 'connected'
  | 'reconnecting'
  | 'closing'
  | 'closed'

export type StreamClientEvent = {
  event_id: string
  sequence_num: number
  event_type: string
  source: string
  payload: Record<string, unknown>
  created_at: string
}

export class SSETransport implements Transport {
  private state: SSETransportState = 'idle'
  private onData?: (data: string) => void
  private onCloseCallback?: (closeCode?: number) => void
  private onEventCallback?: (event: StreamClientEvent) => void
  private headers: Record<string, string>
  private sessionId?: string
  private refreshHeaders?: () => Record<string, string>
  private readonly getAuthHeaders: () => Record<string, string>
  private readonly fetchImpl: typeof fetch
  private readonly httpClient: AxiosInstance

  private abortController: AbortController | null = null
  private lastSequenceNum = 0
  private seenSequenceNums = new Set<number>()

  private reconnectAttempts = 0
  private reconnectStartTime: number | null = null
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private livenessTimer: ReturnType<typeof setTimeout> | null = null
  private postUrl: string

  constructor(
    private readonly url: URL,
    headers: Record<string, string> = {},
    sessionId?: string,
    refreshHeaders?: () => Record<string, string>,
    initialSequenceNum?: number,
    getAuthHeaders?: () => Record<string, string>,
    deps?: { fetchImpl?: typeof fetch; httpClient?: AxiosInstance },
  ) {
    this.headers = { ...headers }
    this.sessionId = sessionId
    this.refreshHeaders = refreshHeaders
    this.getAuthHeaders = getAuthHeaders ?? getSessionIngressAuthHeaders
    this.fetchImpl = deps?.fetchImpl ?? fetch
    this.httpClient = deps?.httpClient ?? axios
    this.postUrl = convertSSEUrlToPostUrl(url)
    if (initialSequenceNum !== undefined && initialSequenceNum > 0) {
      this.lastSequenceNum = initialSequenceNum
    }
  }

  getLastSequenceNum(): number {
    return this.lastSequenceNum
  }

  async connect(): Promise<void> {
    if (this.state !== 'idle' && this.state !== 'reconnecting') {
      return
    }

    this.state = 'reconnecting'
    const sseUrl = new URL(this.url.href)
    if (this.lastSequenceNum > 0) {
      sseUrl.searchParams.set('from_sequence_num', String(this.lastSequenceNum))
    }

    const authHeaders = this.getAuthHeaders()
    const headers: Record<string, string> = {
      ...this.headers,
      ...authHeaders,
      Accept: 'text/event-stream',
      'anthropic-version': '2023-06-01',
      'User-Agent': getClaudeCodeUserAgent(),
    }
    if (authHeaders['Cookie']) {
      delete headers['Authorization']
    }
    if (this.lastSequenceNum > 0) {
      headers['Last-Event-ID'] = String(this.lastSequenceNum)
    }

    this.abortController = new AbortController()

    try {
      const response = await this.fetchImpl(sseUrl.href, {
        headers,
        signal: this.abortController.signal,
      })

      if (!response.ok) {
        if (PERMANENT_HTTP_CODES.has(response.status)) {
          this.state = 'closed'
          this.onCloseCallback?.(response.status)
          return
        }
        this.handleConnectionError()
        return
      }

      if (!response.body) {
        this.handleConnectionError()
        return
      }

      this.state = 'connected'
      this.reconnectAttempts = 0
      this.reconnectStartTime = null
      this.resetLivenessTimer()

      await this.readStream(response.body)
    } catch (error) {
      if (this.abortController?.signal.aborted) {
        return
      }
      logForDebugging(`SSETransport: Connection error: ${errorMessage(error)}`)
      this.handleConnectionError()
    }
  }

  private async readStream(body: ReadableStream<Uint8Array>): Promise<void> {
    const reader = body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''

    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break

        buffer += decoder.decode(value, STREAM_DECODE_OPTS)
        const { frames, remaining } = parseSSEFrames(buffer)
        buffer = remaining

        for (const frame of frames) {
          this.resetLivenessTimer()

          let isDuplicate = false
          if (frame.id) {
            const seqNum = parseInt(frame.id, 10)
            if (!Number.isNaN(seqNum)) {
              if (this.seenSequenceNums.has(seqNum)) {
                isDuplicate = true
                logForDiagnosticsNoPII('warn', 'cli_sse_duplicate_sequence')
              } else {
                this.seenSequenceNums.add(seqNum)
                if (this.seenSequenceNums.size > 1000) {
                  const threshold = this.lastSequenceNum - 200
                  for (const s of this.seenSequenceNums) {
                    if (s < threshold) {
                      this.seenSequenceNums.delete(s)
                    }
                  }
                }
              }
              if (seqNum > this.lastSequenceNum) {
                this.lastSequenceNum = seqNum
              }
            }
          }

          if (!isDuplicate && frame.event && frame.data) {
            this.handleSSEFrame(frame.event, frame.data)
          }
        }
      }
    } catch {
      if (this.abortController?.signal.aborted) return
    } finally {
      reader.releaseLock()
    }

    if (this.state !== 'closing' && this.state !== 'closed') {
      this.handleConnectionError()
    }
  }

  private handleSSEFrame(eventType: string, data: string): void {
    if (eventType !== 'client_event') {
      return
    }

    let ev: StreamClientEvent
    try {
      ev = jsonParse(data) as StreamClientEvent
    } catch {
      return
    }

    const payload = ev.payload
    if (payload && typeof payload === 'object' && 'type' in payload) {
      this.onData?.(jsonStringify(payload) + '\n')
    }

    this.onEventCallback?.(ev)
  }

  private handleConnectionError(): void {
    this.clearLivenessTimer()
    if (this.state === 'closing' || this.state === 'closed') return

    this.abortController?.abort()
    this.abortController = null

    const now = Date.now()
    if (!this.reconnectStartTime) {
      this.reconnectStartTime = now
    }

    const elapsed = now - this.reconnectStartTime
    if (elapsed < RECONNECT_GIVE_UP_MS) {
      if (this.reconnectTimer) {
        clearTimeout(this.reconnectTimer)
        this.reconnectTimer = null
      }
      if (this.refreshHeaders) {
        Object.assign(this.headers, this.refreshHeaders())
      }

      this.state = 'reconnecting'
      this.reconnectAttempts++

      const baseDelay = Math.min(
        RECONNECT_BASE_DELAY_MS * Math.pow(2, this.reconnectAttempts - 1),
        RECONNECT_MAX_DELAY_MS,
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
      this.onCloseCallback?.()
    }
  }

  private readonly onLivenessTimeout = (): void => {
    this.livenessTimer = null
    this.abortController?.abort()
    this.handleConnectionError()
  }

  private resetLivenessTimer(): void {
    this.clearLivenessTimer()
    this.livenessTimer = setTimeout(this.onLivenessTimeout, LIVENESS_TIMEOUT_MS)
    this.livenessTimer.unref?.()
  }

  private clearLivenessTimer(): void {
    if (this.livenessTimer) {
      clearTimeout(this.livenessTimer)
      this.livenessTimer = null
    }
  }

  async write(message: StdoutMessage): Promise<void> {
    const authHeaders = this.getAuthHeaders()
    if (Object.keys(authHeaders).length === 0) {
      return
    }

    const headers: Record<string, string> = {
      ...authHeaders,
      'Content-Type': 'application/json',
      'anthropic-version': '2023-06-01',
      'User-Agent': getClaudeCodeUserAgent(),
    }

    for (let attempt = 1; attempt <= POST_MAX_RETRIES; attempt++) {
      try {
        const response = await this.httpClient.post(this.postUrl, message, {
          headers,
          validateStatus: alwaysValidStatus,
        })

        if (response.status === 200 || response.status === 201) {
          return
        }
        if (
          response.status >= 400 &&
          response.status < 500 &&
          response.status !== 429
        ) {
          return
        }
      } catch {
        // Retry below
      }

      if (attempt === POST_MAX_RETRIES) {
        return
      }
      const delayMs = Math.min(
        POST_BASE_DELAY_MS * Math.pow(2, attempt - 1),
        POST_MAX_DELAY_MS,
      )
      await sleep(delayMs)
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

  setOnClose(callback: (closeCode?: number) => void): void {
    this.onCloseCallback = callback
  }

  setOnEvent(callback: (event: StreamClientEvent) => void): void {
    this.onEventCallback = callback
  }

  close(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    this.clearLivenessTimer()
    this.state = 'closing'
    this.abortController?.abort()
    this.abortController = null
  }
}

export function convertSSEUrlToPostUrl(sseUrl: URL): string {
  let pathname = sseUrl.pathname
  if (pathname.endsWith('/stream')) {
    pathname = pathname.slice(0, -'/stream'.length)
  }
  return `${sseUrl.protocol}//${sseUrl.host}${pathname}`
}
