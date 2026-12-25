/**
 * Provider capability matrix for multi-vendor LLM providers (`anthropic`,
 * `openai`, `openrouter`, `gemini`, `ollama`, `lmstudio`, `vllm`, `local`).
 *
 * Proprietary Anthropic 1P cloud features (claude.ai OAuth, CCR remote sessions,
 * Files API, server-side web search, remote settings/memory sync) are permanently
 * disabled; `anthropic` operates strictly as a peer LLM Messages API provider.
 */

import {
  type ApiProvider,
  getApiProvider,
  isAnthropicProvider,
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

export function getProviderCapabilities(
  provider: ApiProvider = getApiProvider(),
): ProviderCapabilities {
  const isAnthropicFamily = isAnthropicProvider(provider)
  const isLocalZeroEgress = isLocalProvider(provider)

  return {
    provider,
    isAnthropicFamily,
    isLocalZeroEgress,
    supportsFirstPartyAnthropicCloud: false,
    supportsCcrRemoteSessions: false,
    supportsAnthropicFilesApi: false,
    supportsNativeCountTokens:
      provider === 'anthropic' || provider === 'gemini',
    supportsAnthropicServerWebSearch: false,
    supportsPromptCachingControl: isAnthropicFamily,
  }
}

export function supportsFirstPartyAnthropicCloud(
  _provider?: ApiProvider,
): boolean {
  return false
}

export function supportsAnthropicFilesApi(_provider?: ApiProvider): boolean {
  return false
}

export function isLocalZeroEgressProvider(provider?: ApiProvider): boolean {
  return getProviderCapabilities(provider).isLocalZeroEgress
}

export function formatUnsupportedCapabilityError(
  capabilityName: string,
  provider: ApiProvider = getApiProvider(),
): string {
  return `${capabilityName} is disabled in vendor-neutral Copilot CLI (active provider: "${provider}").`
}
