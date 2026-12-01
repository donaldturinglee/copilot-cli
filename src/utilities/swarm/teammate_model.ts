import { CLAUDE_OPUS_4_6_CONFIG } from '../model/configs.js'
import {
  getDefaultHaikuModel,
  getDefaultOpusModel,
  getDefaultSonnetModel,
} from '../model/model.js'
import { getApiProvider } from '../model/providers.js'

/**
 * Returns the hardcoded Opus fallback model for teammates when no model is configured.
 */
export function getHardcodedTeammateModelFallback(): string {
  return CLAUDE_OPUS_4_6_CONFIG[getApiProvider()]
}

/**
 * Resolves a teammate model alias (`sonnet`/`opus`/`haiku`/`inherit` or full ID)
 * to a concrete provider model string.
 */
export function resolveTeammateModel(
  explicitModel?: string,
  parentModel?: string,
): string {
  const candidate = explicitModel?.trim()
  if (!candidate || candidate.toLowerCase() === 'inherit') {
    return parentModel || getDefaultSonnetModel() || getHardcodedTeammateModelFallback()
  }
  const lower = candidate.toLowerCase()
  if (lower === 'sonnet') return getDefaultSonnetModel()
  if (lower === 'opus') return getDefaultOpusModel()
  if (lower === 'haiku') return getDefaultHaikuModel()
  return candidate
}
