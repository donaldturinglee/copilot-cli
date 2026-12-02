import WebSocket from 'ws'
import { getOauthConfig } from '../constants/oauth.js'
import {
  checkAndRefreshOauthTokenIfNeeded,
  getClaudeAiOauthTokens,
} from '../utilities/auth.js'
import { jsonParse } from '../utilities/slow_operations.js'
import { getClaudeCodeUserAgent } from '../utilities/user_agent.js'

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
  if (!options?.accessTokenOverride) {
    await checkAndRefreshOauthTokenIfNeeded()
  }
  const token =
    options?.accessTokenOverride ?? getClaudeAiOauthTokens()?.accessToken
  if (!token) {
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
