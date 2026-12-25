import {
  getApiProvider,
  getProviderBaseUrl,
  isLocalProvider,
} from './model/providers.js'

const PRECONNECT_TIMEOUT_MS = 10_000

let fired = false

function hasProxyOrCustomCertEnv(): boolean {
  return Boolean(
    process.env.HTTPS_PROXY ||
      process.env.https_proxy ||
      process.env.HTTP_PROXY ||
      process.env.http_proxy ||
      process.env.COPILOT_CLI_CLIENT_CERT ||
      process.env.COPILOT_CLI_CLIENT_KEY,
  )
}

/**
 * Initiates a non-blocking HEAD preconnect to the active cloud provider's API
 * origin, or skips completely (returning `null`) for local zero-egress
 * providers or proxied setups.
 */
export async function preconnectActiveProviderApi(
  fetchFn?: typeof fetch,
): Promise<string | null> {
  const provider = getApiProvider()

  if (isLocalProvider(provider) || hasProxyOrCustomCertEnv()) {
    return null
  }

  let origin: string
  try {
    origin = new URL(getProviderBaseUrl(provider)).origin
  } catch {
    return null
  }

  const activeFetch = fetchFn ?? globalThis.fetch
  await activeFetch(origin, {
    method: 'HEAD',
    signal: AbortSignal.timeout(PRECONNECT_TIMEOUT_MS),
  }).catch(() => {})
  return origin
}

export function startApiPreconnect(fetchFn?: typeof fetch): void {
  if (fired) return
  fired = true
  void preconnectActiveProviderApi(fetchFn)
}

export const preconnectAnthropicApi = startApiPreconnect

export function resetApiPreconnectForTesting(): void {
  fired = false
}
