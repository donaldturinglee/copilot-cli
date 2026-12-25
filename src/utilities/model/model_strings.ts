/**
 * Runtime provider model-string table with `settings.modelOverrides` overlay.
 */

import {
  getModelStrings as getModelStringsFromState,
  resetModelStringsForTesting,
  setModelStrings as setModelStringsInState,
} from '../../bootstrap/state.js'
import { getInitialSettings } from '../settings/settings.js'
import {
  ALL_MODEL_CONFIGS,
  CANONICAL_ID_TO_KEY,
  type ModelKey,
} from './configs.js'
import { getApiProvider } from './providers.js'

export { resetModelStringsForTesting }

function buildDefaultModelStringsForProvider(): Record<ModelKey, string> {
  const provider = getApiProvider()
  const result = {} as Record<ModelKey, string>
  for (const [key, cfg] of Object.entries(ALL_MODEL_CONFIGS) as Array<
    [ModelKey, (typeof ALL_MODEL_CONFIGS)[ModelKey]]
  >) {
    result[key] = cfg[provider] ?? cfg.anthropic
  }
  return result
}

function applySettingsModelOverrides(
  base: Record<ModelKey, string>,
): Record<ModelKey, string> {
  const overrides = getInitialSettings().modelOverrides
  if (!overrides) {
    return base
  }
  const merged = { ...base }
  for (const [canonicalId, replacement] of Object.entries(overrides)) {
    const key = CANONICAL_ID_TO_KEY[canonicalId]
    if (key && replacement) {
      merged[key] = replacement
    }
  }
  return merged
}

export function getModelStrings(): Record<ModelKey, string> {
  let cached = getModelStringsFromState()
  if (!cached) {
    const defaults = buildDefaultModelStringsForProvider()
    setModelStringsInState(defaults)
    cached = defaults
  }
  return applySettingsModelOverrides(cached as Record<ModelKey, string>)
}

export async function ensureModelStringsInitialized(): Promise<void> {
  getModelStrings()
}

export function resolveOverriddenModel(modelId: string): string {
  const overrides = getInitialSettings().modelOverrides
  if (!overrides) {
    return modelId
  }
  for (const [canonicalId, overrideValue] of Object.entries(overrides)) {
    if (overrideValue === modelId) {
      return canonicalId
    }
  }
  return modelId
}
