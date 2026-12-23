/**
 * Provider capability matrix for gating first-party Anthropic cloud features,
 * server-side APIs, prompt-cache directives, and zero-egress local inference.
 */

import {
  type ApiProvider,
  getApiProvider,
  isAnthropicProvider,
  isFirstPartyAnthropicBaseUrl,
  isLocalProvider,
} from './model/providers.js'

export interface ProviderCapabilities {
  provider: ApiProvider
  isAnthropicFamily: boolean
  isLocalZeroEgress: boolean
  supportsFirstPartyAnthropicCloud: boolean
  supportsCcrRemoteSessions: boolean
  supportsAnthropicFilesApi: boolean
  supportsNativeCountTokens: boolean
  supportsAnthropicServerWebSearch: boolean
  supportsPromptCachingControl: boolean
}

/**
 * Computes the capability matrix for `provider` (defaulting to the active provider).
 */
export function getProviderCapabilities(
  provider: ApiProvider = getApiProvider(),
): ProviderCapabilities {
  const isAnthropicFamily = isAnthropicProvider(provider)
  const isLocalZeroEgress = isLocalProvider(provider)
  const firstPartyCloud =
    provider === 'firstParty' && isFirstPartyAnthropicBaseUrl()

  return {
    provider,
    isAnthropicFamily,
    isLocalZeroEgress,
    supportsFirstPartyAnthropicCloud: firstPartyCloud,
    supportsCcrRemoteSessions: firstPartyCloud,
    supportsAnthropicFilesApi: provider === 'firstParty',
    supportsNativeCountTokens:
      provider === 'firstParty' ||
      provider === 'bedrock' ||
      provider === 'vertex' ||
      provider === 'foundry' ||
      provider === 'gemini',
    supportsAnthropicServerWebSearch: provider === 'firstParty',
    supportsPromptCachingControl: isAnthropicFamily,
  }
}

/**
 * Returns true only when targeting the first-party Anthropic cloud endpoint.
 */
export function supportsFirstPartyAnthropicCloud(
  provider?: ApiProvider,
): boolean {
  return getProviderCapabilities(provider).supportsFirstPartyAnthropicCloud
}

/**
 * Returns true when the Anthropic Files API (`/v1/files`) is supported.
 */
export function supportsAnthropicFilesApi(provider?: ApiProvider): boolean {
  return getProviderCapabilities(provider).supportsAnthropicFilesApi
}

/**
 * Returns true when the provider is a local zero-egress server (`ollama`, `lmstudio`, `vllm`, `local`).
 */
export function isLocalZeroEgressProvider(provider?: ApiProvider): boolean {
  return getProviderCapabilities(provider).isLocalZeroEgress
}

/**
 * Formats a consistent user-facing error message when a 1P-only capability is
 * invoked on an unsupported provider.
 */
export function formatUnsupportedCapabilityError(
  capabilityName: string,
  provider: ApiProvider = getApiProvider(),
): string {
  return `${capabilityName} is not supported when active provider is "${provider}". Switch to the first-party Anthropic provider ("firstParty") to use this feature.`
}
