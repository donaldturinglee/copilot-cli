/**
 * Standard Anthropic Messages API capability beta assembly (active only when
 * `provider === 'anthropic'`; emits zero proprietary Claude Code / OAuth /
 * internal beta headers).
 */

import memoize from 'lodash-es/memoize.js'
import { getSdkBetas } from '../bootstrap/state.js'
import {
  CONTEXT_1M_BETA_HEADER,
  INTERLEAVED_THINKING_BETA_HEADER,
  STRUCTURED_OUTPUTS_BETA_HEADER,
  TOOL_SEARCH_BETA_HEADER_1P,
} from '../constants/betas.js'
import { has1mContext } from './context.js'
import { logForDebugging } from './debug.js'
import { isEnvTruthy } from './env_utils.js'
import { isFeatureEnabled } from './feature_flags.js'
import { getCanonicalName } from './model/model.js'
import { get3pModelCapabilityOverride } from './model/model_support_overrides.js'
import { getApiProvider, resolveProviderForModel } from './model/providers.js'

export const ALLOWED_SDK_BETAS: readonly string[] = [CONTEXT_1M_BETA_HEADER]

export function filterAllowedSdkBetas(sdkBetas: readonly string[]): {
  allowed: string[]
  disallowed: string[]
} {
  const allowed: string[] = []
  const disallowed: string[] = []
  for (const beta of sdkBetas) {
    if (ALLOWED_SDK_BETAS.includes(beta)) {
      allowed.push(beta)
    } else {
      disallowed.push(beta)
    }
  }
  if (disallowed.length > 0) {
    logForDebugging(`Ignoring disallowed SDK betas: ${disallowed.join(', ')}`)
  }
  return { allowed, disallowed }
}

export function shouldIncludeFirstPartyOnlyBetas(): boolean {
  return false
}

export function shouldUseGlobalCacheScope(): boolean {
  return (
    getApiProvider() === 'anthropic' &&
    !isEnvTruthy(process.env.COPILOT_CLI_DISABLE_EXPERIMENTAL_BETAS)
  )
}

export function modelSupportsIsp(model: string): boolean {
  const override = get3pModelCapabilityOverride(model, 'interleaved_thinking')
  if (override !== undefined) {
    return override
  }
  const resolved = resolveProviderForModel(model)
  if (!resolved.isAnthropicFamily) {
    return false
  }
  const canonical = getCanonicalName(model)
  return !canonical.includes('claude-3-')
}

export function modelSupportsContextManagement(_model: string): boolean {
  return false
}

export function modelSupportsStructuredOutputs(model: string): boolean {
  const resolved = resolveProviderForModel(model)
  if (!resolved.isAnthropicFamily) {
    return true
  }
  const canonical = getCanonicalName(model)
  return (
    canonical.includes('sonnet-4-6') ||
    canonical.includes('sonnet-4-5') ||
    canonical.includes('opus-4-1') ||
    canonical.includes('opus-4-5') ||
    canonical.includes('opus-4-6') ||
    canonical.includes('haiku-4-5')
  )
}

export function modelSupportsAutoMode(_model: string): boolean {
  return isFeatureEnabled('TRANSCRIPT_CLASSIFIER')
}

export function getToolSearchBetaHeader(): string {
  return TOOL_SEARCH_BETA_HEADER_1P
}

const getAllModelBetas = memoize(
  (model: string): string[] => {
    const resolved = resolveProviderForModel(model)
    if (!resolved.isAnthropicFamily) {
      return []
    }
    const betas: string[] = []
    if (has1mContext(model)) {
      betas.push(CONTEXT_1M_BETA_HEADER)
    }
    if (
      !isEnvTruthy(process.env.DISABLE_INTERLEAVED_THINKING) &&
      modelSupportsIsp(model)
    ) {
      betas.push(INTERLEAVED_THINKING_BETA_HEADER)
    }
    return betas
  },
  (model: string) =>
    `${getApiProvider()}:${model}:${process.env.DISABLE_INTERLEAVED_THINKING ?? ''}`,
)

export function getModelBetas(model: string): string[] {
  if (isEnvTruthy(process.env.COPILOT_CLI_DISABLE_EXPERIMENTAL_BETAS)) {
    return []
  }
  return [...getAllModelBetas(model)]
}

export function getMergedBetas(
  model: string,
  _options?: { isAgenticQuery?: boolean },
): string[] {
  const base = getModelBetas(model)
  const sdkBetas = filterAllowedSdkBetas(getSdkBetas() ?? []).allowed
  const merged = new Set<string>([...base, ...sdkBetas].filter(Boolean))
  return Array.from(merged)
}

export function getBedrockExtraBodyParamsBetas(_model: string): string[] {
  return []
}

export function clearBetasCaches(): void {
  getAllModelBetas.cache.clear?.()
}
