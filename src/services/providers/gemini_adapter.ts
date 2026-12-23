/**
 * Native Google Gemini Provider Adapter (`gemini-generate-content` family):
 * - `streamChat`: `POST {baseUrl}/models/{model}:streamGenerateContent?alt=sse`
 * - `completeChat`: `POST {baseUrl}/models/{model}:generateContent`
 * - `listModels`: `GET {baseUrl}/models`
 * - `verifyCredentials`: returns `false` on HTTP 400/401/403 API key errors
 */

import { APIError } from '@anthropic-ai/sdk'
import type {
  BetaMessage,
  BetaRawMessageStreamEvent,
} from '@anthropic-ai/sdk/resources/beta/messages/messages.mjs'
import { randomUUID } from '../../utilities/crypto.js'
import {
  buildNormalizedBetaUsage,
  geminiResponseToBetaMessage,
  mapGeminiFinishReason,
  parseGeminiUsageMetadata,
  toGeminiRequestPayload,
} from './message_translation.js'
import {
  executeProviderFetch,
  parseSseStream,
  throwProviderHttpError,
} from './sse_parser.js'
import type {
  DiscoveredModelInfo,
  LlmProviderAdapter,
  NormalizedLlmRequest,
  ProviderEndpointConfig,
  ProviderTransportOptions,
} from './types.js'

type ActiveGeminiBlock = {
  kind: 'thinking' | 'text'
  blockIndex: number
}

function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, '')
}

function cleanGeminiModelName(modelId: string): string {
  return modelId.replace(/^models\//, '')
}

function buildGeminiHeaders(
  endpoint: ProviderEndpointConfig,
  accept: string,
): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: accept,
  }
  if (endpoint.apiKey && endpoint.apiKey.trim().length > 0) {
    headers['x-goog-api-key'] = endpoint.apiKey.trim()
  }
  if (endpoint.headers) {
    Object.assign(headers, endpoint.headers)
  }
  return headers
}

async function* translateGeminiSseToBetaEvents(
  body: ReadableStream<Uint8Array>,
  fallbackModel: string,
  signal?: AbortSignal,
): AsyncGenerator<BetaRawMessageStreamEvent, void> {
  let emittedMessageStart = false
  let messageId = `msg_${randomUUID()}`
  let resolvedModel = fallbackModel
  let nextBlockIndex = 0
  let activeBlock: ActiveGeminiBlock | null = null
  let sawFunctionCall = false
  let latestFinishReason: unknown = null
  let latestUsage = {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadInputTokens: 0,
  }

  const ensureMessageStart = (): BetaRawMessageStreamEvent | null => {
    if (emittedMessageStart) {
      return null
    }
    emittedMessageStart = true
    return {
      type: 'message_start',
      message: {
        id: messageId,
        type: 'message',
        role: 'assistant',
        model: resolvedModel,
        container: null,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: buildNormalizedBetaUsage(latestUsage),
      },
    }
  }

  function* closeActiveBlock(): Generator<BetaRawMessageStreamEvent, void> {
    if (!activeBlock) {
      return
    }
    yield {
      type: 'content_block_stop',
      index: activeBlock.blockIndex,
    }
    activeBlock = null
  }

  for await (const sse of parseSseStream(body, signal)) {
    const trimmed = sse.data.trim()
    if (!trimmed) {
      continue
    }

    let chunk: Record<string, unknown>
    try {
      const parsed: unknown = JSON.parse(trimmed)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        continue
      }
      chunk = parsed as Record<string, unknown>
    } catch {
      continue
    }

    if (typeof chunk.responseId === 'string' && chunk.responseId.length > 0) {
      messageId = chunk.responseId
    }
    if (
      typeof chunk.modelVersion === 'string' &&
      chunk.modelVersion.length > 0
    ) {
      resolvedModel = chunk.modelVersion
    }

    if (chunk.usageMetadata && typeof chunk.usageMetadata === 'object') {
      latestUsage = parseGeminiUsageMetadata(chunk.usageMetadata)
    }

    const startEvt = ensureMessageStart()
    if (startEvt) {
      yield startEvt
    }

    const candidates = Array.isArray(chunk.candidates) ? chunk.candidates : []
    const firstCandidate =
      candidates[0] && typeof candidates[0] === 'object'
        ? (candidates[0] as Record<string, unknown>)
        : undefined
    if (!firstCandidate) {
      continue
    }

    if (
      firstCandidate.finishReason !== undefined &&
      firstCandidate.finishReason !== null
    ) {
      latestFinishReason = firstCandidate.finishReason
    }

    const candidateContent =
      firstCandidate.content && typeof firstCandidate.content === 'object'
        ? (firstCandidate.content as Record<string, unknown>)
        : undefined
    const parts = Array.isArray(candidateContent?.parts)
      ? candidateContent.parts
      : []

    for (const rawPart of parts) {
      if (!rawPart || typeof rawPart !== 'object') continue
      const part = rawPart as Record<string, unknown>

      // 1. Thought / thinking part
      if (part.thought === true) {
        const thoughtText = typeof part.text === 'string' ? part.text : ''
        const thoughtSig =
          typeof part.thoughtSignature === 'string' ? part.thoughtSignature : ''
        if (thoughtText.length > 0 || thoughtSig.length > 0) {
          if (activeBlock?.kind !== 'thinking') {
            yield* closeActiveBlock()
            const idx = nextBlockIndex++
            activeBlock = { kind: 'thinking', blockIndex: idx }
            yield {
              type: 'content_block_start',
              index: idx,
              content_block: {
                type: 'thinking',
                thinking: '',
                signature: '',
              },
            }
          }
          if (thoughtText.length > 0) {
            yield {
              type: 'content_block_delta',
              index: activeBlock.blockIndex,
              delta: {
                type: 'thinking_delta',
                thinking: thoughtText,
              },
            }
          }
          if (thoughtSig.length > 0) {
            yield {
              type: 'content_block_delta',
              index: activeBlock.blockIndex,
              delta: {
                type: 'signature_delta',
                signature: thoughtSig,
              },
            }
          }
        }
        continue
      }

      // 2. Function call part
      if (part.functionCall && typeof part.functionCall === 'object') {
        sawFunctionCall = true
        yield* closeActiveBlock()
        const idx = nextBlockIndex++
        const fc = part.functionCall as Record<string, unknown>
        const callId =
          typeof fc.id === 'string' && fc.id.length > 0
            ? fc.id
            : `toolu_gemini_${idx}_${randomUUID().slice(0, 8)}`
        const fnName =
          typeof fc.name === 'string' && fc.name.length > 0
            ? fc.name
            : 'unknown_tool'
        const argsObj =
          fc.args && typeof fc.args === 'object' && !Array.isArray(fc.args)
            ? (fc.args as Record<string, unknown>)
            : {}
        const argsJson = JSON.stringify(argsObj)

        yield {
          type: 'content_block_start',
          index: idx,
          content_block: {
            type: 'tool_use',
            id: callId,
            name: fnName,
            input: {},
          },
        }
        yield {
          type: 'content_block_delta',
          index: idx,
          delta: {
            type: 'input_json_delta',
            partial_json: argsJson,
          },
        }
        yield {
          type: 'content_block_stop',
          index: idx,
        }
        continue
      }

      // 3. Regular text part
      if (typeof part.text === 'string' && part.text.length > 0) {
        if (activeBlock?.kind !== 'text') {
          yield* closeActiveBlock()
          const idx = nextBlockIndex++
          activeBlock = { kind: 'text', blockIndex: idx }
          yield {
            type: 'content_block_start',
            index: idx,
            content_block: {
              type: 'text',
              text: '',
              citations: null,
            },
          }
        }
        yield {
          type: 'content_block_delta',
          index: activeBlock.blockIndex,
          delta: {
            type: 'text_delta',
            text: part.text,
          },
        }
      }
    }
  }

  const finalStartEvt = ensureMessageStart()
  if (finalStartEvt) {
    yield finalStartEvt
  }

  yield* closeActiveBlock()

  const stopReason = mapGeminiFinishReason(latestFinishReason, sawFunctionCall)

  yield {
    type: 'message_delta',
    delta: {
      container: null,
      stop_reason: stopReason,
      stop_sequence: null,
    },
    usage: {
      input_tokens: latestUsage.inputTokens,
      output_tokens: latestUsage.outputTokens,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: latestUsage.cacheReadInputTokens,
      server_tool_use: null,
    },
  }

  yield {
    type: 'message_stop',
  }
}

export class GeminiProviderAdapter implements LlmProviderAdapter {
  readonly id = 'gemini' as const
  readonly family = 'gemini-generate-content' as const

  async streamChat(
    req: NormalizedLlmRequest,
    opts: ProviderTransportOptions,
  ): Promise<{
    stream: AsyncIterable<BetaRawMessageStreamEvent>
    requestId?: string
    response: Response
  }> {
    const cleanModel = cleanGeminiModelName(
      req.model || opts.endpoint.modelId,
    )
    const base = normalizeBaseUrl(opts.endpoint.baseUrl)
    const url = `${base}/models/${encodeURIComponent(cleanModel)}:streamGenerateContent?alt=sse`
    const payload = toGeminiRequestPayload(req)
    const headers = buildGeminiHeaders(opts.endpoint, 'text/event-stream')

    const response = await executeProviderFetch(
      url,
      {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      },
      opts,
    )

    if (!response.ok) {
      await throwProviderHttpError(response, this.id)
    }

    if (!response.body) {
      throw APIError.generate(
        response.status,
        { message: '[gemini] Streaming response contained no body' },
        '[gemini] Streaming response contained no body',
        response.headers,
      )
    }

    const requestId =
      response.headers.get('x-goog-request-id') ??
      response.headers.get('x-request-id') ??
      undefined

    return {
      stream: translateGeminiSseToBetaEvents(
        response.body,
        cleanModel,
        opts.signal,
      ),
      requestId,
      response,
    }
  }

  async completeChat(
    req: NormalizedLlmRequest,
    opts: ProviderTransportOptions,
  ): Promise<{
    data: BetaMessage
    requestId?: string
    headers: Headers
  }> {
    const cleanModel = cleanGeminiModelName(
      req.model || opts.endpoint.modelId,
    )
    const base = normalizeBaseUrl(opts.endpoint.baseUrl)
    const url = `${base}/models/${encodeURIComponent(cleanModel)}:generateContent`
    const payload = toGeminiRequestPayload(req)
    const headers = buildGeminiHeaders(opts.endpoint, 'application/json')

    const response = await executeProviderFetch(
      url,
      {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      },
      opts,
    )

    if (!response.ok) {
      await throwProviderHttpError(response, this.id)
    }

    const json = (await response.json()) as Record<string, unknown>
    const data = geminiResponseToBetaMessage(json, cleanModel)
    const requestId =
      response.headers.get('x-goog-request-id') ??
      response.headers.get('x-request-id') ??
      undefined

    return {
      data,
      requestId,
      headers: response.headers,
    }
  }

  async listModels(
    opts: ProviderTransportOptions,
  ): Promise<DiscoveredModelInfo[]> {
    const base = normalizeBaseUrl(opts.endpoint.baseUrl)
    const url = `${base}/models`
    const headers = buildGeminiHeaders(opts.endpoint, 'application/json')

    const response = await executeProviderFetch(
      url,
      {
        method: 'GET',
        headers,
      },
      opts,
    )

    if (!response.ok) {
      await throwProviderHttpError(response, this.id)
    }

    const json = (await response.json()) as Record<string, unknown>
    const rawModels = Array.isArray(json.models) ? json.models : []
    const models: DiscoveredModelInfo[] = []

    for (const rawItem of rawModels) {
      if (!rawItem || typeof rawItem !== 'object') continue
      const item = rawItem as Record<string, unknown>
      const rawName = typeof item.name === 'string' ? item.name : ''
      const id = cleanGeminiModelName(rawName)
      if (!id) continue

      models.push({
        id,
        provider: opts.endpoint.provider,
        ...(typeof item.displayName === 'string'
          ? { displayName: item.displayName }
          : {}),
        ...(typeof item.inputTokenLimit === 'number'
          ? { contextWindow: item.inputTokenLimit }
          : {}),
        ...(typeof item.outputTokenLimit === 'number'
          ? { maxOutputTokens: item.outputTokenLimit }
          : {}),
      })
    }

    return models
  }

  async verifyCredentials(opts: ProviderTransportOptions): Promise<boolean> {
    if (
      opts.endpoint.requiresApiKey &&
      (!opts.endpoint.apiKey || opts.endpoint.apiKey.trim().length === 0)
    ) {
      return false
    }

    try {
      await this.listModels(opts)
      return true
    } catch (err) {
      if (
        err instanceof APIError &&
        (err.status === 400 || err.status === 401 || err.status === 403)
      ) {
        return false
      }
      throw err
    }
  }
}
