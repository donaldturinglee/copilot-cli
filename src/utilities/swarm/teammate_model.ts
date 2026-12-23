import { CLAUDE_OPUS_4_6_CONFIG } from '../model/configs.js'
import { resolveProviderTierModel } from '../model/model.js'
import { getApiProvider, isAnthropicProvider } from '../model/providers.js'

/**
 * Returns the hardcoded reasoning fallback model for teammates when no model is configured.
 */
export function getHardcodedTeammateModelFallback(): string {
  const provider = getApiProvider()
  return isAnthropicProvider(provider)
    ? CLAUDE_OPUS_4_6_CONFIG[provider]
    : resolveProviderTierModel('reasoning')
}

/**
 * Resolves a teammate model alias (`sonnet`/`opus`/`haiku`/`balanced`/`reasoning`/`fast`/`inherit` or full ID)
 * to a concrete provider model string.
 */
export function resolveTeammateModel(
  explicitModel?: string,
  parentModel?: string,
): string {
  const candidate = explicitModel?.trim()
  const lower = candidate?.toLowerCase()
  if (!candidate || lower === 'inherit') {
    return (
      parentModel ||
      resolveProviderTierModel('balanced') ||
      getHardcodedTeammateModelFallback()
    )
  }
  if (lower === 'sonnet' || lower === 'balanced') {
    return resolveProviderTierModel('balanced', parentModel)
  }
  if (lower === 'opus' || lower === 'reasoning') {
    return resolveProviderTierModel('reasoning', parentModel)
  }
  if (lower === 'haiku' || lower === 'fast') {
    return resolveProviderTierModel('fast', parentModel)
  }
  return candidate
}
