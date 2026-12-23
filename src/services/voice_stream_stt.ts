import WebSocket from 'ws'
import { getOauthConfig } from '../constants/oauth.js'
import {
  checkAndRefreshOauthTokenIfNeeded,
  getClaudeAiOauthTokens,
} from '../utilities/auth.js'
import { getApiProvider } from '../utilities/model/providers.js'
import { jsonParse } from '../utilities/slow_operations.js'
import { getClaudeCodeUserAgent } from '../utilities/user_agent.js'
import {
  type HttpSttConfig,
  resolveHttpSttConfig,
  transcribePcm16WithHttpStt,
} from './voice_stt_providers.js'

export const VOICE_SAMPLE_RATE_HZ = 16_000
export const VOICE_CHANNELS = 1
export const VOICE_ENCODING = 'linear16'

const VOICE_STREAM_PATH = '/api/ws/speech_to_text/voice_stream'
const KEEPALIVE_MSG = '{"type":"KeepAlive"}'
const CLOSE_STREAM_MSG = '{"type":"CloseStream"}'

export type FinalizeSource =
  | 'post_closestream_endpoint'
  | 'no_data_timeout'
  | 'safety_timeout'
  | 'ws_close'
  | 'ws_already_closed'

export type VoiceStreamCallbacks = {
  onTranscript: (text: string, isFinal: boolean) => void
  onError: (error: string, opts?: { fatal?: boolean }) => void
  onClose: () => void
  onReady?: (connection: VoiceStreamConnection) => void
}

export type VoiceStreamConnection = {
  send: (pcm16Chunk: Buffer) => void
  finalize: () => Promise<FinalizeSource>
  close: () => void
  isConnected: () => boolean
}

function createHttpBufferedVoiceConnection(
  callbacks: VoiceStreamCallbacks,
  httpConfig: HttpSttConfig,
  options?: {
    language?: string
    keyterms?: readonly string[]
  },
): VoiceStreamConnection {
  let open = true
  let finalized = false
  let closeEmitted = false
  const chunks: Buffer[] = []

  function emitCloseOnce(): void {
    if (!closeEmitted) {
      closeEmitted = true
      callbacks.onClose()
    }
  }

  const connection: VoiceStreamConnection = {
    send(pcm16Chunk: Buffer) {
      if (open && !finalized && pcm16Chunk.byteLength > 0) {
        chunks.push(Buffer.from(pcm16Chunk))
      }
    },
    async finalize(): Promise<FinalizeSource> {
      if (!open || finalized) {
        return 'ws_already_closed'
      }
      finalized = true
      open = false
      const combined =
        chunks.length > 0 ? Buffer.concat(chunks) : Buffer.alloc(0)
      chunks.length = 0

      if (combined.byteLength === 0) {
        emitCloseOnce()
        return 'post_closestream_endpoint'
      }

      try {
        const text = await transcribePcm16WithHttpStt(combined, {
          endpointUrl: httpConfig.endpointUrl,
          apiKey: httpConfig.apiKey,
          model: httpConfig.model,
          sampleRate: VOICE_SAMPLE_RATE_HZ,
          channels: VOICE_CHANNELS,
          language: options?.language,
          prompt: options?.keyterms?.length
            ? options.keyterms.join(', ')
            : undefined,
        })
        const trimmed = text.trim()
        if (trimmed.length > 0) {
          callbacks.onTranscript(trimmed, true)
        }
        emitCloseOnce()
        return 'post_closestream_endpoint'
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err)
        callbacks.onError(errMsg)
        emitCloseOnce()
        return 'ws_close'
      }
    },
    close() {
      if (!open) {
        return
      }
      open = false
      chunks.length = 0
      emitCloseOnce()
    },
    isConnected() {
      return open
    },
  }

  queueMicrotask(() => {
    callbacks.onReady?.(connection)
  })

  return connection
}

export async function connectVoiceStream(
  callbacks: VoiceStreamCallbacks,
  options?: {
    wsUrlOverride?: string
    accessTokenOverride?: string
    language?: string
    keyterms?: readonly string[]
    noDataTimeoutMs?: number
    safetyTimeoutMs?: number
  },
): Promise<VoiceStreamConnection | null> {
  const activeProvider = getApiProvider()
  const preferWebSocket =
    Boolean(options?.wsUrlOverride) || activeProvider === 'firstParty'

  let token: string | undefined
  if (preferWebSocket) {
    if (!options?.accessTokenOverride) {
      await checkAndRefreshOauthTokenIfNeeded()
    }
    token =
      options?.accessTokenOverride ?? getClaudeAiOauthTokens()?.accessToken
  }

  if (!preferWebSocket || !token) {
    const httpConfig = resolveHttpSttConfig()
    if (httpConfig) {
      return createHttpBufferedVoiceConnection(callbacks, httpConfig, {
        language: options?.language,
        keyterms: options?.keyterms,
      })
    }
    return null
  }

  const baseWs =
    options?.wsUrlOverride ??
    process.env.VOICE_STREAM_BASE_URL ??
    getOauthConfig()
      .BASE_API_URL.replace(/^https:/, 'wss:')
      .replace(/^http:/, 'ws:')

  const targetUrl = new URL(
    options?.wsUrlOverride ? baseWs : `${baseWs.replace(/\/+$/, '')}${VOICE_STREAM_PATH}`,
  )
  targetUrl.searchParams.set('sample_rate', String(VOICE_SAMPLE_RATE_HZ))
  targetUrl.searchParams.set('encoding', VOICE_ENCODING)
  targetUrl.searchParams.set('channels', String(VOICE_CHANNELS))
  if (options?.language) {
    targetUrl.searchParams.set('language', options.language)
  }
  if (options?.keyterms?.length) {
    targetUrl.searchParams.set('keyterms', options.keyterms.join(','))
  }

  const ws = new WebSocket(targetUrl.toString(), {
    headers: {
      Authorization: `Bearer ${token}`,
      'User-Agent': getClaudeCodeUserAgent(),
    },
  })

  let connected = false
  let finalizing = false
  let finalizeResolver: ((source: FinalizeSource) => void) | null = null
  let keepAliveTimer: ReturnType<typeof setInterval> | null = null

  function settleFinalize(source: FinalizeSource): void {
    const fn = finalizeResolver
    if (fn) {
      finalizeResolver = null
      fn(source)
    }
  }

  const connection: VoiceStreamConnection = {
    send(pcm16Chunk: Buffer) {
      if (connected && ws.readyState === WebSocket.OPEN) {
        ws.send(pcm16Chunk)
      }
    },
    finalize(): Promise<FinalizeSource> {
      if (!connected || ws.readyState !== WebSocket.OPEN) {
        return Promise.resolve('ws_already_closed')
      }
      finalizing = true
      return new Promise<FinalizeSource>(resolve => {
        const noDataTimer = setTimeout(() => {
          settleFinalize('no_data_timeout')
          ws.close()
        }, options?.noDataTimeoutMs ?? 1_500)
        const safetyTimer = setTimeout(() => {
          settleFinalize('safety_timeout')
          ws.close()
        }, options?.safetyTimeoutMs ?? 5_000)

        finalizeResolver = src => {
          clearTimeout(noDataTimer)
          clearTimeout(safetyTimer)
          resolve(src)
        }
        ws.send(CLOSE_STREAM_MSG)
      })
    },
    close() {
      if (keepAliveTimer) {
        clearInterval(keepAliveTimer)
        keepAliveTimer = null
      }
      connected = false
      if (
        ws.readyState === WebSocket.OPEN ||
        ws.readyState === WebSocket.CONNECTING
      ) {
        ws.close()
      }
    },
    isConnected() {
      return connected && ws.readyState === WebSocket.OPEN
    },
  }

  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => {
      connected = true
      keepAliveTimer = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(KEEPALIVE_MSG)
        }
      }, 8_000)
      keepAliveTimer.unref?.()
      callbacks.onReady?.(connection)
      resolve()
    })
    ws.once('error', err => {
      if (!connected) reject(err)
    })
  }).catch(err => {
    callbacks.onError(err instanceof Error ? err.message : String(err), {
      fatal: true,
    })
    return null
  })

  if (!connected) {
    return null
  }

  ws.on('message', raw => {
    const parsed = jsonParse(raw.toString('utf8')) as Record<
      string,
      unknown
    > | null
    if (!parsed || typeof parsed !== 'object') return

    if (parsed['type'] === 'TranscriptText' && typeof parsed['data'] === 'string') {
      callbacks.onTranscript(parsed['data'], false)
    } else if (parsed['type'] === 'TranscriptEndpoint') {
      callbacks.onTranscript('', true)
      if (finalizing) {
        settleFinalize('post_closestream_endpoint')
        connection.close()
      }
    } else if (parsed['type'] === 'TranscriptError' || parsed['type'] === 'error') {
      const desc =
        typeof parsed['description'] === 'string'
          ? parsed['description']
          : typeof parsed['message'] === 'string'
            ? parsed['message']
            : 'Voice stream error'
      callbacks.onError(desc)
    }
  })

  ws.on('close', () => {
    connected = false
    if (keepAliveTimer) {
      clearInterval(keepAliveTimer)
      keepAliveTimer = null
    }
    settleFinalize('ws_close')
    callbacks.onClose()
  })

  return connection
}
