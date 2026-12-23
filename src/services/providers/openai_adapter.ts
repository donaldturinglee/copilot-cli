/**
 * OpenAI-Compatible Chat Completions Provider Adapter (`openai`, `openrouter`,
 * `ollama`, `lmstudio`, `vllm`, `local`):
 * - Translates `NormalizedLlmRequest` into `/chat/completions` payloads
 *   (including `o1`/`o3`/`o4`/`gpt-5` `max_completion_tokens` & `reasoning_effort`,
 *   structured `json_schema` `response_format`, and `stream_options.include_usage`).
 * - Converts OpenAI SSE chunk streams into strictly sequenced, zero-gap
 *   Anthropic `BetaRawMessageStreamEvent`s (`message_start` -> indexed
 *   `content_block_start` / `content_block_delta` / `content_block_stop` ->
 *   `message_delta` -> `message_stop`).
 */

import { APIError } from '@anthropic-ai/sdk'
import type {
  BetaMessage,
  BetaRawMessageStreamEvent,
} from '@anthropic-ai/sdk/resources/beta/messages/messages.mjs'
import { randomUUID } from '../../utilities/crypto.js'
import {
  buildNormalizedBetaUsage,
  isOpenAiReasoningModel,
  mapOpenAiFinishReason,
  openAiCompletionToBetaMessage,
  parseOpenAiUsage,
  sanitizeJsonSchemaForOpenAi,
  toOpenAiMessages,
  toOpenAiToolChoice,
  toOpenAiTools,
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
  OpenAiCompatibleProviderId,
  ProviderEndpointConfig,
  ProviderTransportOptions,
} from './types.js'

type ActiveStreamBlock =
  | { kind: 'thinking'; blockIndex: number }
  | { kind: 'text'; blockIndex: number }
  | {
      kind: 'tool_use'
      blockIndex: number
      toolCallSlot: number
      hasEmittedArgs: boolean
    }

function resolveOpenAiReasoningEffort(
  req: NormalizedLlmRequest,
): 'low' | 'medium' | 'high' | undefined {
  if (req.effort) {
    switch (req.effort) {
      case 'low':
        return 'low'
      case 'medium':
        return 'medium'
      case 'high':
      case 'max':
        return 'high'
    }
  }
  if (req.thinkingConfig && req.thinkingConfig.type !== 'disabled') {
    if (req.thinkingConfig.type === 'enabled') {
      if (req.thinkingConfig.budgetTokens <= 4096) {
        return 'low'
      }
      if (req.thinkingConfig.budgetTokens <= 16384) {
        return 'medium'
      }
      return 'high'
    }
    return 'medium'
  }
  return undefined
}

export function buildOpenAiChatRequestBody(
  req: NormalizedLlmRequest,
  providerId: OpenAiCompatibleProviderId,
  endpoint: ProviderEndpointConfig,
  stream: boolean,
): Record<string, unknown> {
  const model = req.model || endpoint.modelId
  const reasoningModel = isOpenAiReasoningModel(model)

  const body: Record<string, unknown> = {
    model,
    messages: toOpenAiMessages(req.systemPrompt, req.messages),
    stream,
  }

  if (reasoningModel) {
    body.max_completion_tokens = req.maxOutputTokens
    const effort = resolveOpenAiReasoningEffort(req)
    if (effort) {
      body.reasoning_effort = effort
    }
  } else {
    body.max_tokens = req.maxOutputTokens
    if (req.temperature !== undefined) {
      body.temperature = req.temperature
    }
  }

  if (req.stopSequences && req.stopSequences.length > 0) {
    body.stop = req.stopSequences
  }

  if (req.tools.length > 0) {
    body.tools = toOpenAiTools(req.tools)
  }

  const mappedChoice = toOpenAiToolChoice(req.toolChoice)
  if (mappedChoice !== undefined && (req.tools.length > 0 || mappedChoice === 'none')) {
    body.tool_choice = mappedChoice
  }

  if (req.outputFormat?.type === 'json_schema') {
    const cleanSchema = sanitizeJsonSchemaForOpenAi(req.outputFormat.schema)
    body.response_format = {
      type: 'json_schema',
      json_schema: {
        name: 'structured_output',
        schema: cleanSchema,
        ...(req.outputFormat.schema.additionalProperties === false
          ? { strict: true }
          : {}),
      },
    }
  }

  if (stream && (providerId === 'openai' || providerId === 'openrouter')) {
    body.stream_options = { include_usage: true }
  }

  if (req.extraBody) {
    Object.assign(body, req.extraBody)
    body.stream = stream
  }

  return body
}

function buildOpenAiHeaders(
  providerId: OpenAiCompatibleProviderId,
  endpoint: ProviderEndpointConfig,
  accept: string,
): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: accept,
  }

  if (endpoint.apiKey && endpoint.apiKey.trim().length > 0) {
    headers.Authorization = `Bearer ${endpoint.apiKey.trim()}`
  }

  if (providerId === 'openrouter') {
    headers['HTTP-Referer'] = 'https://github.com/copilot-cli'
    headers['X-Title'] = 'Copilot CLI'
  }

  if (endpoint.headers) {
    Object.assign(headers, endpoint.headers)
  }

  return headers
}

function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, '')
}

async function* translateOpenAiSseToBetaEvents(
  body: ReadableStream<Uint8Array>,
  fallbackModel: string,
  signal?: AbortSignal,
): AsyncGenerator<BetaRawMessageStreamEvent, void> {
  let emittedMessageStart = false
  let messageId = `msg_${randomUUID()}`
  let resolvedModel = fallbackModel
  let nextBlockIndex = 0
  let activeBlock: ActiveStreamBlock | null = null
  let latestFinishReason: unknown = null
  let sawToolCall = false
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
    if (activeBlock.kind === 'tool_use' && !activeBlock.hasEmittedArgs) {
      yield {
        type: 'content_block_delta',
        index: activeBlock.blockIndex,
        delta: {
          type: 'input_json_delta',
          partial_json: '{}',
        },
      }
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

    if (typeof chunk.id === 'string' && chunk.id.length > 0) {
      messageId = chunk.id
    }
    if (typeof chunk.model === 'string' && chunk.model.length > 0) {
      resolvedModel = chunk.model
    }

    if (chunk.usage && typeof chunk.usage === 'object') {
      latestUsage = parseOpenAiUsage(chunk.usage)
    }

    const startEvt = ensureMessageStart()
    if (startEvt) {
      yield startEvt
    }

    const choices = Array.isArray(chunk.choices) ? chunk.choices : []
    const firstChoice =
      choices[0] && typeof choices[0] === 'object'
        ? (choices[0] as Record<string, unknown>)
        : undefined
    if (!firstChoice) {
      continue
    }

    if (
      firstChoice.finish_reason !== undefined &&
      firstChoice.finish_reason !== null
    ) {
      latestFinishReason = firstChoice.finish_reason
    }

    const delta =
      firstChoice.delta && typeof firstChoice.delta === 'object'
        ? (firstChoice.delta as Record<string, unknown>)
        : undefined
    if (!delta) {
      continue
    }

    // 1. Reasoning / thinking delta (`reasoning_content` or `reasoning`)
    const reasoningChunk =
      typeof delta.reasoning_content === 'string'
        ? delta.reasoning_content
        : typeof delta.reasoning === 'string'
          ? delta.reasoning
          : ''
    if (reasoningChunk.length > 0) {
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
      yield {
        type: 'content_block_delta',
        index: activeBlock.blockIndex,
        delta: {
          type: 'thinking_delta',
          thinking: reasoningChunk,
        },
      }
    }

    // 2. Text delta (`delta.content`)
    if (typeof delta.content === 'string' && delta.content.length > 0) {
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
          text: delta.content,
        },
      }
    }

    // 3. Streamed tool calls (`delta.tool_calls[]`)
    if (Array.isArray(delta.tool_calls)) {
      for (const rawTc of delta.tool_calls) {
        if (!rawTc || typeof rawTc !== 'object') continue
        const tc = rawTc as Record<string, unknown>
        const slot = typeof tc.index === 'number' ? tc.index : 0
        const fn =
          tc.function && typeof tc.function === 'object'
            ? (tc.function as Record<string, unknown>)
            : undefined
        sawToolCall = true

        if (
          activeBlock?.kind !== 'tool_use' ||
          activeBlock.toolCallSlot !== slot
        ) {
          yield* closeActiveBlock()
          const idx = nextBlockIndex++
          const callId =
            typeof tc.id === 'string' && tc.id.length > 0
              ? tc.id
              : `call_${slot}_${randomUUID().slice(0, 8)}`
          const fnName =
            typeof fn?.name === 'string' && fn.name.length > 0
              ? fn.name
              : 'unknown_tool'
          activeBlock = {
            kind: 'tool_use',
            blockIndex: idx,
            toolCallSlot: slot,
            hasEmittedArgs: false,
          }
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
        }

        if (typeof fn?.arguments === 'string' && fn.arguments.length > 0) {
          activeBlock.hasEmittedArgs = true
          yield {
            type: 'content_block_delta',
            index: activeBlock.blockIndex,
            delta: {
              type: 'input_json_delta',
              partial_json: fn.arguments,
            },
          }
        }
      }
    }
  }

  const finalStartEvt = ensureMessageStart()
  if (finalStartEvt) {
    yield finalStartEvt
  }

  yield* closeActiveBlock()

  const stopReason = mapOpenAiFinishReason(latestFinishReason, sawToolCall)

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

export class OpenAiCompatibleProviderAdapter implements LlmProviderAdapter {
  readonly id: OpenAiCompatibleProviderId
  readonly family = 'openai-chat' as const

  constructor(id: OpenAiCompatibleProviderId) {
    this.id = id
  }

  async streamChat(
    req: NormalizedLlmRequest,
    opts: ProviderTransportOptions,
  ): Promise<{
    stream: AsyncIterable<BetaRawMessageStreamEvent>
    requestId?: string
    response: Response
  }> {
    const url = `${normalizeBaseUrl(opts.endpoint.baseUrl)}/chat/completions`
    const body = buildOpenAiChatRequestBody(req, this.id, opts.endpoint, true)
    const headers = buildOpenAiHeaders(
      this.id,
      opts.endpoint,
      'text/event-stream',
    )

    const response = await executeProviderFetch(
      url,
      {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      },
      opts,
    )

    if (!response.ok) {
      await throwProviderHttpError(response, this.id)
    }

    if (!response.body) {
      throw APIError.generate(
        response.status,
        { message: `[${this.id}] Streaming response contained no body` },
        `[${this.id}] Streaming response contained no body`,
        response.headers,
      )
    }

    const requestId =
      response.headers.get('x-request-id') ??
      response.headers.get('request-id') ??
      undefined
    const fallbackModel = req.model || opts.endpoint.modelId

    return {
      stream: translateOpenAiSseToBetaEvents(
        response.body,
        fallbackModel,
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
    const url = `${normalizeBaseUrl(opts.endpoint.baseUrl)}/chat/completions`
    const body = buildOpenAiChatRequestBody(req, this.id, opts.endpoint, false)
    const headers = buildOpenAiHeaders(
      this.id,
      opts.endpoint,
      'application/json',
    )

    const response = await executeProviderFetch(
      url,
      {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      },
      opts,
    )

    if (!response.ok) {
      await throwProviderHttpError(response, this.id)
    }

    const json = (await response.json()) as Record<string, unknown>
    const fallbackModel = req.model || opts.endpoint.modelId
    const data = openAiCompletionToBetaMessage(json, fallbackModel)
    const requestId =
      response.headers.get('x-request-id') ??
      response.headers.get('request-id') ??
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
    const url = `${normalizeBaseUrl(opts.endpoint.baseUrl)}/models`
    const headers = buildOpenAiHeaders(
      this.id,
      opts.endpoint,
      'application/json',
    )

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
    const rawList = Array.isArray(json.data)
      ? json.data
      : Array.isArray(json.models)
        ? json.models
        : []

    const models: DiscoveredModelInfo[] = []
    for (const rawItem of rawList) {
      if (!rawItem || typeof rawItem !== 'object') continue
      const item = rawItem as Record<string, unknown>
      const id =
        typeof item.id === 'string'
          ? item.id
          : typeof item.name === 'string'
            ? item.name
            : ''
      if (!id) continue

      const topProvider =
        item.top_provider && typeof item.top_provider === 'object'
          ? (item.top_provider as Record<string, unknown>)
          : undefined

      const contextWindow =
        typeof item.context_length === 'number'
          ? item.context_length
          : typeof item.context_window === 'number'
            ? item.context_window
            : typeof topProvider?.context_length === 'number'
              ? topProvider.context_length
              : undefined

      const maxOutputTokens =
        typeof item.max_completion_tokens === 'number'
          ? item.max_completion_tokens
          : typeof item.max_output_tokens === 'number'
            ? item.max_output_tokens
            : typeof topProvider?.max_completion_tokens === 'number'
              ? topProvider.max_completion_tokens
              : undefined

      models.push({
        id,
        provider: opts.endpoint.provider,
        ...(typeof item.name === 'string' ? { displayName: item.name } : {}),
        ...(contextWindow !== undefined ? { contextWindow } : {}),
        ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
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
