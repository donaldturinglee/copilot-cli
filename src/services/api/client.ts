/**
 * Vendor-neutral HTTP transport configuration & native `AnthropicProviderAdapter`
 * client wrapper (zero `@anthropic-ai/sdk` dependency, zero proprietary session
 * or telemetry headers).
 */

import { getIsNonInteractiveSession } from '../../bootstrap/state.js'
import type { LlmMockClient } from '../../types/llm_ir.js'
import { getApiKeyFromApiKeyHelper } from '../../utilities/auth.js'
import { randomUUID } from '../../utilities/crypto.js'
import { logForDebugging } from '../../utilities/debug.js'
import {
  getProviderApiKey,
  getProviderBaseUrl,
  resolveProviderForModel,
} from '../../utilities/model/providers.js'
import { getAnthropicProviderAdapter } from '../providers/registry.js'
import type { ProviderEndpointConfig } from '../providers/types.js'

export const CLIENT_REQUEST_ID_HEADER = 'x-client-request-id'

const DEFAULT_API_TIMEOUT_MS = 600_000

export interface GetAnthropicClientOptions {
  apiKey?: string
  maxRetries?: number
  model?: string
  fetchOverride?: typeof fetch
  source?: string
}

/**
 * Parses newline-delimited `Name: Value` pairs from `COPILOT_CLI_CUSTOM_HEADERS`
 * (or `ANTHROPIC_CUSTOM_HEADERS` when explicitly passed).
 */
export function parseCustomHeaders(
  raw: string | undefined = process.env.COPILOT_CLI_CUSTOM_HEADERS ??
    process.env.ANTHROPIC_CUSTOM_HEADERS,
): Record<string, string> {
  if (!raw) {
    return {}
  }
  const headers: Record<string, string> = {}
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const colonIdx = trimmed.indexOf(':')
    if (colonIdx <= 0) continue
    const name = trimmed.slice(0, colonIdx).trim()
    const value = trimmed.slice(colonIdx + 1).trim()
    if (name) {
      headers[name] = value
    }
  }
  return headers
}

/**
 * Resolves the API request timeout in milliseconds (`API_TIMEOUT_MS` or 10 min).
 */
export function getApiTimeoutMs(): number {
  const raw = process.env.API_TIMEOUT_MS
  if (raw) {
    const parsed = Number(raw)
    if (!Number.isNaN(parsed) && parsed > 0) {
      return parsed
    }
  }
  return DEFAULT_API_TIMEOUT_MS
}

function buildWrappedFetch(
  baseFetch: typeof fetch,
  source: string | undefined,
): typeof fetch {
  const wrapped = async (
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1],
  ): Promise<Response> => {
    const requestId = randomUUID()
    const headers = new Headers(init?.headers)
    if (!headers.has(CLIENT_REQUEST_ID_HEADER)) {
      headers.set(CLIENT_REQUEST_ID_HEADER, requestId)
    }

    let pathname = ''
    try {
      const urlString =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url
      pathname = new URL(urlString).pathname
    } catch {
      pathname = String(input)
    }

    logForDebugging(
      `[API REQUEST] ${pathname} ${CLIENT_REQUEST_ID_HEADER}=${headers.get(CLIENT_REQUEST_ID_HEADER) ?? requestId}${source ? ` source=${source}` : ''}`,
    )

    return baseFetch(input, {
      ...init,
      headers,
    })
  }
  return wrapped as typeof fetch
}

/**
 * Creates a lightweight native `fetch`/SSE transport client backed by
 * `AnthropicProviderAdapter` for the `anthropic` provider.
 */
export async function getAnthropicClient(
  options: GetAnthropicClientOptions = {},
): Promise<LlmMockClient> {
  const { apiKey, model, fetchOverride, source } = options
  const adapter = getAnthropicProviderAdapter()
  const timeoutMs = getApiTimeoutMs()
  const routed = model ? resolveProviderForModel(model) : null
  const baseUrl = routed?.baseUrl ?? getProviderBaseUrl('anthropic')
  const helperKey = await getApiKeyFromApiKeyHelper(
    getIsNonInteractiveSession(),
  )
  const effectiveApiKey =
    apiKey ?? routed?.apiKey ?? getProviderApiKey('anthropic') ?? helperKey

  const endpoint: ProviderEndpointConfig = {
    provider: 'anthropic',
    family: 'anthropic-messages',
    modelId: routed?.modelId || model || 'claude-sonnet-4-6',
    baseUrl,
    ...(effectiveApiKey ? { apiKey: effectiveApiKey } : {}),
    requiresApiKey: true,
    headers: parseCustomHeaders(),
  }

  const wrappedFetch = buildWrappedFetch(
    fetchOverride ?? globalThis.fetch,
    source,
  )

  return {
    beta: {
      messages: {
        create(
          params: Record<string, unknown>,
          reqOpts?: { signal?: AbortSignal },
        ) {
          const isStream = params.stream === true
          if (isStream) {
            return {
              async withResponse() {
                const res = await adapter.streamMessagesRaw(params, {
                  endpoint,
                  signal: reqOpts?.signal,
                  fetchOverride: wrappedFetch,
                  timeoutMs,
                })
                return {
                  data: res.stream,
                  request_id: res.requestId ?? null,
                  response: res.response,
                }
              },
            }
          }

          const promise = adapter.completeMessagesRaw(params, {
            endpoint,
            signal: reqOpts?.signal,
            fetchOverride: wrappedFetch,
            timeoutMs,
          })

          const thenable = promise.then(res => res.data) as Promise<unknown> & {
            withResponse: () => Promise<{
              data: unknown
              request_id: string | null
              response: { headers: Headers }
            }>
            asResponse: () => Promise<{ headers: Headers }>
          }

          thenable.withResponse = async () => {
            const res = await promise
            return {
              data: res.data,
              request_id: res.requestId ?? null,
              response: { headers: res.headers },
            }
          }

          thenable.asResponse = async () => {
            const res = await promise
            return { headers: res.headers }
          }

          return thenable
        },

        async countTokens(
          params: Record<string, unknown>,
          reqOpts?: { signal?: AbortSignal },
        ): Promise<{ input_tokens: number }> {
          return adapter.countTokensRaw(params, {
            endpoint,
            signal: reqOpts?.signal,
            fetchOverride: wrappedFetch,
            timeoutMs,
          })
        },
      },
    },
  }
}
