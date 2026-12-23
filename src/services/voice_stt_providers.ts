/**
 * Multi-vendor and local keyless HTTP speech-to-text (OpenAI Whisper
 * `/v1/audio/transcriptions`, `whisper.cpp`, Faster-Whisper) with 44-byte
 * RIFF/WAVE PCM16 LE encoding.
 */

import {
  getProviderApiKey,
  getProviderBaseUrl,
} from '../utilities/model/providers.js'

const WAV_HEADER_BYTES = 44
const PCM_BITS_PER_SAMPLE = 16
const DEFAULT_STT_MODEL = 'whisper-1'

/** Resolved HTTP speech-to-text endpoint configuration. */
export interface HttpSttConfig {
  endpointUrl: string
  apiKey?: string
  model: string
}

/** Options for transcribing a 16-bit PCM buffer over an HTTP Whisper endpoint. */
export interface HttpSttTranscribeOptions {
  language?: string
  prompt?: string
  sampleRate?: number
  channels?: number
  endpointUrl?: string
  apiKey?: string
  model?: string
}

/**
 * Wraps a raw 16-bit little-endian Linear PCM buffer in a standard 44-byte
 * RIFF/WAVE header.
 */
export function encodePcm16ToWav(
  pcm16Buffer: Buffer,
  sampleRate = 16_000,
  channels = 1,
): Buffer {
  const bytesPerSample = PCM_BITS_PER_SAMPLE / 8
  const byteRate = sampleRate * channels * bytesPerSample
  const blockAlign = channels * bytesPerSample
  const dataSize = pcm16Buffer.byteLength

  const header = Buffer.alloc(WAV_HEADER_BYTES)
  header.write('RIFF', 0, 'ascii')
  header.writeUInt32LE(36 + dataSize, 4)
  header.write('WAVE', 8, 'ascii')
  header.write('fmt ', 12, 'ascii')
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(channels, 22)
  header.writeUInt32LE(sampleRate, 24)
  header.writeUInt32LE(byteRate, 28)
  header.writeUInt16LE(blockAlign, 32)
  header.writeUInt16LE(PCM_BITS_PER_SAMPLE, 34)
  header.write('data', 36, 'ascii')
  header.writeUInt32LE(dataSize, 40)

  return Buffer.concat([header, pcm16Buffer])
}

/**
 * Resolves the active HTTP Whisper STT endpoint from `COPILOT_CLI_STT_BASE_URL`
 * (supporting keyless local `whisper.cpp` / Faster-Whisper servers) or OpenAI
 * provider credentials.
 */
export function resolveHttpSttConfig(): HttpSttConfig | null {
  const sttBase = process.env.COPILOT_CLI_STT_BASE_URL?.trim()
  const model = process.env.COPILOT_CLI_STT_MODEL?.trim() || DEFAULT_STT_MODEL

  if (sttBase) {
    const cleanBase = sttBase.replace(/\/+$/, '')
    const endpointUrl = cleanBase.endsWith('/transcriptions')
      ? cleanBase
      : `${cleanBase}/audio/transcriptions`
    const apiKey =
      process.env.COPILOT_CLI_STT_API_KEY?.trim() || getProviderApiKey('openai')
    return {
      endpointUrl,
      ...(apiKey ? { apiKey } : {}),
      model,
    }
  }

  const openAiKey = getProviderApiKey('openai')
  if (openAiKey) {
    const cleanBase = getProviderBaseUrl('openai').replace(/\/+$/, '')
    return {
      endpointUrl: `${cleanBase}/audio/transcriptions`,
      apiKey: openAiKey,
      model,
    }
  }

  return null
}

/**
 * Encodes `pcm16Buffer` as WAV and posts `multipart/form-data` to an OpenAI-
 * or Whisper-compatible `/audio/transcriptions` endpoint.
 */
export async function transcribePcm16WithHttpStt(
  pcm16Buffer: Buffer,
  options?: HttpSttTranscribeOptions,
): Promise<string> {
  const resolved = resolveHttpSttConfig()
  const endpointUrl = options?.endpointUrl?.trim() || resolved?.endpointUrl
  if (!endpointUrl) {
    throw new Error('No HTTP speech-to-text endpoint configured')
  }

  const apiKey =
    options?.apiKey !== undefined
      ? options.apiKey.trim() || undefined
      : resolved?.apiKey
  const model =
    options?.model?.trim() || resolved?.model || DEFAULT_STT_MODEL

  const wavBuffer = encodePcm16ToWav(
    pcm16Buffer,
    options?.sampleRate ?? 16_000,
    options?.channels ?? 1,
  )

  const formData = new FormData()
  formData.append(
    'file',
    new Blob([new Uint8Array(wavBuffer)], { type: 'audio/wav' }),
    'speech.wav',
  )
  formData.append('model', model)
  if (options?.language && options.language.trim().length > 0) {
    formData.append('language', options.language.trim())
  }
  if (options?.prompt && options.prompt.trim().length > 0) {
    formData.append('prompt', options.prompt.trim())
  }

  const headers: Record<string, string> = {}
  if (apiKey) {
    headers['Authorization'] = `Bearer ${apiKey}`
  }

  const response = await fetch(endpointUrl, {
    method: 'POST',
    headers,
    body: formData,
  })

  if (!response.ok) {
    const errText = await response.text().catch(() => '')
    throw new Error(
      `HTTP STT request failed (${response.status}): ${errText || response.statusText}`,
    )
  }

  const rawBody = await response.text()
  const trimmed = rawBody.trim()
  if (!trimmed) {
    return ''
  }

  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const textVal = (parsed as Record<string, unknown>).text
      if (typeof textVal === 'string') {
        return textVal
      }
    }
    if (typeof parsed === 'string') {
      return parsed
    }
  } catch {
    // Plain-text Whisper transcription response
  }

  return trimmed
}
