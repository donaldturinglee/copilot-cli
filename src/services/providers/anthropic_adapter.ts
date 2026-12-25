/**
 * Native HTTP/SSE Anthropic Messages API Provider Adapter (`anthropic`):
 * - Uses native WHATWG `fetch` and `parseSseStream` with zero `@anthropic-ai/sdk`
 *   dependency.
 * - Supports standard `https://api.anthropic.com` and any `ANTHROPIC_BASE_URL`
 *   compatible proxy/gateway (`/v1/messages`, `/v1/messages/count_tokens`, `/v1/models`).
 * - Sends vendor-neutral `copilot-cli` User-Agent and omits proprietary Claude Code
 *   billing/session/OAuth headers.
 */

import {
  APIError,
  type BetaMessage,
  type BetaRawMessageStreamEvent,
} from '../../types/llm_ir.js'
import { getUserAgent } from '../../utilities/http.js'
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

export const ANTHROPIC_API_VERSION = '2023-06-01'

export function resolveAnthropicApiUrl(
  baseUrl: string,
  subpath: string,
): string {
  const trimmed = (baseUrl || 'https://api.anthropic.com')
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/v1$/i, '')
  const normalizedPath = subpath.startsWith('/') ? subpath : `/${subpath}`
  return `${trimmed}${normalizedPath}`
}

export function buildAnthropicHeaders(
  endpoint: ProviderEndpointConfig,
  accept: string,
  betas?: readonly string[],
): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: accept,
    'anthropic-version': ANTHROPIC_API_VERSION,
    'User-Agent': getUserAgent(),
  }

  const key = endpoint.apiKey?.trim()
  if (key) {
    const authTokenEnv = process.env.ANTHROPIC_AUTH_TOKEN?.trim()
    const apiKeyEnv = process.env.ANTHROPIC_API_KEY?.trim()
    if (authTokenEnv && !apiKeyEnv && key === authTokenEnv) {
      headers.Authorization = `Bearer ${key}`
    } else {
      headers['x-api-key'] = key
    }
  }

  if (betas && betas.length > 0) {
    headers['anthropic-beta'] = Array.from(new Set(betas.filter(Boolean))).join(
      ',',
    )
  }

  if (endpoint.headers) {
    Object.assign(headers, endpoint.headers)
  }

  return headers
}

export function buildAnthropicRequestBody(
  req: NormalizedLlmRequest,
  endpoint: ProviderEndpointConfig,
  stream: boolean,
): Record<string, unknown> {
  const model = req.model || endpoint.modelId
  const body: Record<string, unknown> = {
    model,
    max_tokens: req.maxOutputTokens,
    messages: req.messages,
    stream,
  }

  if (req.systemPrompt && req.systemPrompt.trim().length > 0) {
    body.system = req.systemPrompt
  }

  if (req.tools.length > 0) {
    body.tools = req.tools.map(t => ({
      name: t.name,
      ...(t.description ? { description: t.description } : {}),
      input_schema: t.input_schema,
    }))
  }

  if (req.toolChoice) {
    body.tool_choice = req.toolChoice
  }

  if (req.stopSequences && req.stopSequences.length > 0) {
    body.stop_sequences = req.stopSequences
  }

  if (req.thinkingConfig && req.thinkingConfig.type !== 'disabled') {
    if (req.thinkingConfig.type === 'adaptive') {
      body.thinking = { type: 'adaptive' }
    } else {
      body.thinking = {
        type: 'enabled',
        budget_tokens: Math.min(
          Math.max(1024, req.maxOutputTokens - 1),
          req.thinkingConfig.budgetTokens,
        ),
      }
    }
  } else if (req.temperature !== undefined) {
    body.temperature = req.temperature
  }

  if (req.outputFormat?.type === 'json_schema') {
    body.output_config = {
      ...((body.output_config as Record<string, unknown> | undefined) ?? {}),
      format: req.outputFormat,
    }
  }

  if (req.extraBody) {
    Object.assign(body, req.extraBody)
    body.stream = stream
  }

  return body
}

function attachAbortControllerToStream(
  generator: AsyncGenerator<BetaRawMessageStreamEvent, void>,
  controller: AbortController,
): AsyncIterable<BetaRawMessageStreamEvent> & { controller: AbortController } {
  const wrapped = {
    controller,
    [Symbol.asyncIterator]() {
      return generator
    },
  }
  return wrapped
}

async function* parseAnthropicSseEvents(
  body: ReadableStream<Uint8Array>,
  headers: Headers,
  signal?: AbortSignal,
): AsyncGenerator<BetaRawMessageStreamEvent, void> {
  for await (const evt of parseSseStream(body, signal)) {
    const trimmed = evt.data.trim()
    if (!trimmed || evt.event === 'ping') {
      continue
    }
    let parsed: Record<string, unknown>
    try {
      parsed = JSON.parse(trimmed) as Record<string, unknown>
    } catch {
      continue
    }
    if (parsed.type === 'ping') {
      continue
    }
    if (parsed.type === 'error' || evt.event === 'error') {
      const errObj =
        parsed.error && typeof parsed.error === 'object'
          ? (parsed.error as Record<string, unknown>)
          : parsed
      const msg =
        typeof errObj.message === 'string'
          ? errObj.message
          : 'Anthropic SSE stream error'
      throw APIError.generate(500, parsed, `[anthropic] ${msg}`, headers)
    }
    yield parsed as unknown as BetaRawMessageStreamEvent
  }
}

export class AnthropicProviderAdapter implements LlmProviderAdapter {
  readonly id = 'anthropic' as const
  readonly family = 'anthropic-messages' as const

  async streamMessagesRaw(
    rawPayload: Record<string, unknown>,
    opts: ProviderTransportOptions & { betas?: readonly string[] },
  ): Promise<{
    stream: AsyncIterable<BetaRawMessageStreamEvent> & {
      controller: AbortController
    }
    requestId?: string
    response: Response
  }> {
    const { betas: payloadBetas, ...restPayload } = rawPayload as Record<
      string,
      unknown
    > & { betas?: string[] }
    const mergedBetas = opts.betas ?? payloadBetas
    const url = resolveAnthropicApiUrl(opts.endpoint.baseUrl, '/v1/messages')
    const headers = buildAnthropicHeaders(
      opts.endpoint,
      'text/event-stream',
      mergedBetas,
    )

    const streamAbort = new AbortController()
    const forwardAbort = (): void => streamAbort.abort()
    opts.signal?.addEventListener('abort', forwardAbort, { once: true })

    const response = await executeProviderFetch(
      url,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ ...restPayload, stream: true }),
      },
      {
        ...opts,
        signal: opts.signal ?? streamAbort.signal,
      },
    )

    if (!response.ok) {
      opts.signal?.removeEventListener('abort', forwardAbort)
      await throwProviderHttpError(response, 'anthropic')
    }

    if (!response.body) {
      opts.signal?.removeEventListener('abort', forwardAbort)
      throw APIError.generate(
        502,
        { message: '[anthropic] Empty streaming response body' },
        '[anthropic] Empty streaming response body',
        response.headers,
      )
    }

    const requestId =
      response.headers.get('request-id') ??
      response.headers.get('x-request-id') ??
      undefined

    const responseBody = response.body
    const gen = (async function* () {
      try {
        yield* parseAnthropicSseEvents(
          responseBody,
          response.headers,
          opts.signal ?? streamAbort.signal,
        )
      } finally {
        opts.signal?.removeEventListener('abort', forwardAbort)
      }
    })()

    return {
      stream: attachAbortControllerToStream(gen, streamAbort),
      ...(requestId ? { requestId } : {}),
      response,
    }
  }

  async completeMessagesRaw(
    rawPayload: Record<string, unknown>,
    opts: ProviderTransportOptions & { betas?: readonly string[] },
  ): Promise<{
    data: BetaMessage
    requestId?: string
    headers: Headers
  }> {
    const { betas: payloadBetas, ...restPayload } = rawPayload as Record<
      string,
      unknown
    > & { betas?: string[] }
    const mergedBetas = opts.betas ?? payloadBetas
    const url = resolveAnthropicApiUrl(opts.endpoint.baseUrl, '/v1/messages')
    const headers = buildAnthropicHeaders(
      opts.endpoint,
      'application/json',
      mergedBetas,
    )

    const response = await executeProviderFetch(
      url,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ ...restPayload, stream: false }),
      },
      opts,
    )

    if (!response.ok) {
      await throwProviderHttpError(response, 'anthropic')
    }

    const data = (await response.json()) as BetaMessage
    const requestId =
      response.headers.get('request-id') ??
      response.headers.get('x-request-id') ??
      undefined

    return {
      data,
      ...(requestId ? { requestId } : {}),
      headers: response.headers,
    }
  }

  async countTokensRaw(
    rawPayload: Record<string, unknown>,
    opts: ProviderTransportOptions & { betas?: readonly string[] },
  ): Promise<{ input_tokens: number }> {
    const { betas: payloadBetas, ...restPayload } = rawPayload as Record<
      string,
      unknown
    > & { betas?: string[] }
    const mergedBetas = opts.betas ?? payloadBetas
    const url = resolveAnthropicApiUrl(
      opts.endpoint.baseUrl,
      '/v1/messages/count_tokens',
    )
    const headers = buildAnthropicHeaders(
      opts.endpoint,
      'application/json',
      mergedBetas,
    )

    const response = await executeProviderFetch(
      url,
      {
        method: 'POST',
        headers,
        body: JSON.stringify(restPayload),
      },
      opts,
    )

    if (!response.ok) {
      await throwProviderHttpError(response, 'anthropic')
    }

    const parsed = (await response.json()) as { input_tokens?: unknown }
    return {
      input_tokens:
        typeof parsed.input_tokens === 'number' ? parsed.input_tokens : 0,
    }
  }

  async streamChat(
    req: NormalizedLlmRequest,
    opts: ProviderTransportOptions,
  ): Promise<{
    stream: AsyncIterable<BetaRawMessageStreamEvent>
    requestId?: string
    response: Response
  }> {
    const payload = buildAnthropicRequestBody(req, opts.endpoint, true)
    return this.streamMessagesRaw(payload, opts)
  }

  async completeChat(
    req: NormalizedLlmRequest,
    opts: ProviderTransportOptions,
  ): Promise<{
    data: BetaMessage
    requestId?: string
    headers: Headers
  }> {
    const payload = buildAnthropicRequestBody(req, opts.endpoint, false)
    return this.completeMessagesRaw(payload, opts)
  }

  async listModels(
    opts: ProviderTransportOptions,
  ): Promise<DiscoveredModelInfo[]> {
    const url = resolveAnthropicApiUrl(opts.endpoint.baseUrl, '/v1/models')
    const headers = buildAnthropicHeaders(opts.endpoint, 'application/json')
    const response = await executeProviderFetch(
      url,
      { method: 'GET', headers },
      opts,
    )
    if (!response.ok) {
      await throwProviderHttpError(response, 'anthropic')
    }
    const payload = (await response.json()) as {
      data?: Array<{
        id?: string
        display_name?: string
        created_at?: string
      }>
    }
    const items = Array.isArray(payload.data) ? payload.data : []
    return items
      .filter((item): item is { id: string; display_name?: string; created_at?: string } =>
        typeof item?.id === 'string' && item.id.length > 0,
      )
      .map(item => ({
        id: item.id,
        provider: 'anthropic' as const,
        ...(item.display_name ? { displayName: item.display_name } : {}),
        ...(item.created_at ? { modifiedAt: item.created_at } : {}),
      }))
  }

  async verifyCredentials(opts: ProviderTransportOptions): Promise<boolean> {
    if (!opts.endpoint.apiKey || !opts.endpoint.apiKey.trim()) {
      return false
    }
    try {
      await this.completeMessagesRaw(
        {
          model: opts.endpoint.modelId || 'claude-haiku-4-5-20251001',
          max_tokens: 1,
          messages: [{ role: 'user', content: 'ping' }],
        },
        opts,
      )
      return true
    } catch (err) {
      if (err instanceof APIError && (err.status === 401 || err.status === 403)) {
        return false
      }
      throw err
    }
  }
}
