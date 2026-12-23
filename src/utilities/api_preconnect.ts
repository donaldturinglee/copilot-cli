import { isEnvTruthy } from './env_utils.js'
import {
  getApiProvider,
  getProviderBaseUrl,
  isAnthropicProvider,
  isLocalProvider,
} from './model/providers.js'

const DEFAULT_BASE_API_URL = 'https://api.anthropic.com'
const PRECONNECT_TIMEOUT_MS = 10_000

let fired = false

function hasProxyOrCustomCertEnv(includeAnthropicSocket: boolean): boolean {
  return Boolean(
    process.env.HTTPS_PROXY ||
      process.env.https_proxy ||
      process.env.HTTP_PROXY ||
      process.env.http_proxy ||
      (includeAnthropicSocket && process.env.ANTHROPIC_UNIX_SOCKET) ||
      process.env.COPILOT_CLI_CLIENT_CERT ||
      process.env.COPILOT_CLI_CLIENT_KEY,
  )
}

/**
 * Initiates a non-blocking HEAD preconnect to the active cloud provider's API
 * origin, or skips completely (returning `null`) for local zero-egress
 * providers, cloud IAM gateways (Bedrock/Vertex/Foundry), or proxied setups.
 */
export async function preconnectActiveProviderApi(
  fetchFn?: typeof fetch,
): Promise<string | null> {
  const provider = getApiProvider()

  if (isLocalProvider(provider)) {
    return null
  }

  if (isAnthropicProvider(provider)) {
    if (
      provider !== 'firstParty' ||
      isEnvTruthy(process.env.COPILOT_CLI_USE_BEDROCK) ||
      isEnvTruthy(process.env.COPILOT_CLI_USE_VERTEX) ||
      isEnvTruthy(process.env.COPILOT_CLI_USE_FOUNDRY)
    ) {
      return null
    }
    if (hasProxyOrCustomCertEnv(true)) {
      return null
    }
    const baseUrl = process.env.ANTHROPIC_BASE_URL || DEFAULT_BASE_API_URL
    const activeFetch = fetchFn ?? globalThis.fetch
    await activeFetch(baseUrl, {
      method: 'HEAD',
      signal: AbortSignal.timeout(PRECONNECT_TIMEOUT_MS),
    }).catch(() => {})
    return baseUrl
  }

  if (hasProxyOrCustomCertEnv(false)) {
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

/**
 * Initiates a one-shot non-blocking HEAD preconnect to the active provider API
 * to warm DNS and TLS connections early in startup.
 */
export function preconnectAnthropicApi(): void {
  if (fired) return
  fired = true
  void preconnectActiveProviderApi()
}

export function resetApiPreconnectForTesting(): void {
  fired = false
}
