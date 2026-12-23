/**
 * Local & Self-Hosted LLM Provider Adapter (`ollama`, `lmstudio`, `vllm`, `local`):
 * - Wraps `OpenAiCompatibleProviderAdapter` with keyless local transport support.
 * - Overrides `listModels` for `ollama` to query native `{origin}/api/tags` first
 *   (capturing `family`, `sizeBytes`, and `modifiedAt`) before falling back to
 *   OpenAI-compatible `{baseUrl}/models`.
 * - Provides `probeLocalProviderHealth` for low-latency local server liveness checks.
 */

import { APIError, APIUserAbortError } from '@anthropic-ai/sdk'
import type {
  BetaMessage,
  BetaRawMessageStreamEvent,
} from '@anthropic-ai/sdk/resources/beta/messages/messages.mjs'
import { OpenAiCompatibleProviderAdapter } from './openai_adapter.js'
import { executeProviderFetch } from './sse_parser.js'
import type {
  DiscoveredModelInfo,
  LlmProviderAdapter,
  LocalProviderId,
  NormalizedLlmRequest,
  ProviderTransportOptions,
} from './types.js'

export interface LocalProviderHealthResult {
  reachable: boolean
  latencyMs: number
  error?: string
}

/**
 * Probes whether a local LLM daemon (`ollama`, `lmstudio`, `vllm`, or generic
 * OpenAI-compatible server) is listening and responsive at `baseUrl`.
 */
export async function probeLocalProviderHealth(
  baseUrl: string,
  opts?: { fetchOverride?: typeof fetch; timeoutMs?: number },
): Promise<LocalProviderHealthResult> {
  const start = performance.now()
  const fetchFn = opts?.fetchOverride ?? globalThis.fetch
  const timeoutMs = opts?.timeoutMs ?? 2_500
  const cleanBase = baseUrl.replace(/\/+$/, '')

  const controller = new AbortController()
  const timer = setTimeout(() => {
    controller.abort()
  }, timeoutMs)
  timer.unref?.()

  try {
    const modelsRes = await fetchFn(`${cleanBase}/models`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    })

    if (modelsRes.ok) {
      return {
        reachable: true,
        latencyMs: Math.max(0, Math.round(performance.now() - start)),
      }
    }

    // Fallback for bare Ollama daemon URLs (e.g. `http://localhost:11434` without `/v1`)
    if (modelsRes.status === 404) {
      const origin = new URL(cleanBase).origin
      const tagsRes = await fetchFn(`${origin}/api/tags`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      })
      if (tagsRes.ok) {
        return {
          reachable: true,
          latencyMs: Math.max(0, Math.round(performance.now() - start)),
        }
      }
    }

    return {
      reachable: false,
      latencyMs: Math.max(0, Math.round(performance.now() - start)),
      error: `HTTP ${modelsRes.status}${modelsRes.statusText ? ` ${modelsRes.statusText}` : ''}`,
    }
  } catch (err) {
    return {
      reachable: false,
      latencyMs: Math.max(0, Math.round(performance.now() - start)),
      error: err instanceof Error ? err.message : String(err),
    }
  } finally {
    clearTimeout(timer)
  }
}

export class LocalProviderAdapter implements LlmProviderAdapter {
  readonly id: LocalProviderId
  readonly family = 'openai-chat' as const
  private readonly inner: OpenAiCompatibleProviderAdapter

  constructor(id: LocalProviderId) {
    this.id = id
    this.inner = new OpenAiCompatibleProviderAdapter(id)
  }

  streamChat(
    req: NormalizedLlmRequest,
    opts: ProviderTransportOptions,
  ): Promise<{
    stream: AsyncIterable<BetaRawMessageStreamEvent>
    requestId?: string
    response: Response
  }> {
    return this.inner.streamChat(req, opts)
  }

  completeChat(
    req: NormalizedLlmRequest,
    opts: ProviderTransportOptions,
  ): Promise<{
    data: BetaMessage
    requestId?: string
    headers: Headers
  }> {
    return this.inner.completeChat(req, opts)
  }

  async listModels(
    opts: ProviderTransportOptions,
  ): Promise<DiscoveredModelInfo[]> {
    if (this.id === 'ollama') {
      const ollamaModels = await this.tryListOllamaNativeTags(opts)
      if (ollamaModels !== null) {
        return ollamaModels
      }
    }
    return this.inner.listModels(opts)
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
      if (err instanceof APIUserAbortError) {
        throw err
      }
      if (
        err instanceof APIError &&
        (err.status === 400 || err.status === 401 || err.status === 403)
      ) {
        return false
      }
      return false
    }
  }

  private async tryListOllamaNativeTags(
    opts: ProviderTransportOptions,
  ): Promise<DiscoveredModelInfo[] | null> {
    let origin: string
    try {
      origin = new URL(opts.endpoint.baseUrl).origin
    } catch {
      return null
    }

    const headers: Record<string, string> = {
      Accept: 'application/json',
    }
    if (opts.endpoint.apiKey && opts.endpoint.apiKey.trim().length > 0) {
      headers.Authorization = `Bearer ${opts.endpoint.apiKey.trim()}`
    }
    if (opts.endpoint.headers) {
      Object.assign(headers, opts.endpoint.headers)
    }

    try {
      const response = await executeProviderFetch(
        `${origin}/api/tags`,
        {
          method: 'GET',
          headers,
        },
        opts,
      )

      if (!response.ok) {
        return null
      }

      const json = (await response.json()) as Record<string, unknown>
      if (!Array.isArray(json.models)) {
        return null
      }

      const discovered: DiscoveredModelInfo[] = []
      for (const rawItem of json.models) {
        if (!rawItem || typeof rawItem !== 'object') continue
        const item = rawItem as Record<string, unknown>
        const name =
          typeof item.name === 'string'
            ? item.name
            : typeof item.model === 'string'
              ? item.model
              : ''
        if (!name) continue

        const details =
          item.details && typeof item.details === 'object'
            ? (item.details as Record<string, unknown>)
            : undefined

        discovered.push({
          id: name,
          provider: opts.endpoint.provider,
          displayName: name,
          ...(typeof details?.family === 'string'
            ? { family: details.family }
            : {}),
          ...(typeof item.size === 'number' ? { sizeBytes: item.size } : {}),
          ...(typeof item.modified_at === 'string'
            ? { modifiedAt: item.modified_at }
            : {}),
        })
      }

      return discovered
    } catch (err) {
      if (err instanceof APIUserAbortError || opts.signal?.aborted) {
        throw err instanceof APIUserAbortError ? err : new APIUserAbortError()
      }
      return null
    }
  }
}
