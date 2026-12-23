/**
 * Model alias resolution, canonical naming, default model selection,
 * `opusplan` runtime switching, and human-readable display formatting.
 */

import {
  getMainLoopModelOverride,
  setInitialMainLoopModel,
} from '../../bootstrap/state.js'
import type { PermissionMode } from '../../types/permissions.js'
import {
  getSubscriptionType,
  isClaudeAiSubscriber,
  isMaxSubscriber,
  isProSubscriber,
  isTeamPremiumSubscriber,
} from '../auth.js'
import {
  has1mContext,
  is1mContextDisabled,
  modelSupports1m,
} from '../context.js'
import { isEnvTruthy } from '../env_utils.js'
import { getInitialSettings } from '../settings/settings.js'
import { getAntModelOverrideConfig, resolveAntModel } from './ant_models.js'
import { isModelAllowed } from './model_allowlist.js'
import { getModelStrings, resolveOverriddenModel } from './model_strings.js'
import {
  type ApiProvider,
  getApiProvider,
  isAnthropicProvider,
  isLocalProvider,
  parseProviderModelSpec,
  resolveProviderForModel,
} from './providers.js'

export type ModelShortName = string
export type ModelTier = 'fast' | 'balanced' | 'reasoning'

const ABSTRACT_TIER_ALIASES = new Set([
  'sonnet',
  'opus',
  'haiku',
  'opusplan',
  'fast',
  'balanced',
  'reasoning',
  'best',
])

const LEGACY_1P_OPUS_IDS = new Set([
  'claude-opus-4-20250514',
  'claude-opus-4-1-20250805',
  'claude-opus-4-0',
  'claude-opus-4-1',
])

function nonEmptyEnv(value: string | undefined): string | undefined {
  if (!value) {
    return undefined
  }
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

/**
 * Strips `[1m]` / `[2m]` context suffix tags and any recognized leading
 * `<provider>:` prefix before sending a bare model ID to an API.
 */
export function normalizeModelStringForApi(model: string): string {
  const withoutContextSuffix = model.replace(/\[(1|2)m\]/gi, '')
  return parseProviderModelSpec(withoutContextSuffix).modelId
}

/**
 * Maps a model ID or alias to its canonical short name.
 * Pure and safe at module top level; version order matters (`4-6` before `4`,
 * `-mini`/`-nano` before base).
 */
export function firstPartyNameToCanonical(name: string): ModelShortName {
  const lower = normalizeModelStringForApi(name).toLowerCase()
  if (lower.includes('opus-4-6')) return 'claude-opus-4-6'
  if (lower.includes('opus-4-5')) return 'claude-opus-4-5'
  if (lower.includes('opus-4-1')) return 'claude-opus-4-1'
  if (lower.includes('opus-4')) return 'claude-opus-4'
  if (lower.includes('sonnet-4-6')) return 'claude-sonnet-4-6'
  if (lower.includes('sonnet-4-5')) return 'claude-sonnet-4-5'
  if (lower.includes('sonnet-4')) return 'claude-sonnet-4'
  if (lower.includes('3-7-sonnet')) return 'claude-3-7-sonnet'
  if (lower.includes('3-5-sonnet')) return 'claude-3-5-sonnet'
  if (lower.includes('haiku-4-5')) return 'claude-haiku-4-5'
  if (lower.includes('3-5-haiku')) return 'claude-3-5-haiku'
  if (lower.includes('3-opus')) return 'claude-3-opus'
  if (lower.includes('3-sonnet')) return 'claude-3-sonnet'
  if (lower.includes('3-haiku')) return 'claude-3-haiku'

  const leaf = lower.includes('/')
    ? lower.slice(lower.lastIndexOf('/') + 1)
    : lower
  if (leaf.startsWith('gpt-4.1-mini')) return 'gpt-4.1-mini'
  if (leaf.startsWith('gpt-4.1-nano')) return 'gpt-4.1-nano'
  if (leaf.startsWith('gpt-4.1')) return 'gpt-4.1'
  if (leaf.startsWith('gpt-4o-mini')) return 'gpt-4o-mini'
  if (leaf.startsWith('gpt-4o')) return 'gpt-4o'
  if (leaf.startsWith('o3-mini')) return 'o3-mini'
  if (/^o3(?:-\d{4}-\d{2}-\d{2})?$/.test(leaf)) return 'o3'
  if (leaf.startsWith('o4-mini')) return 'o4-mini'
  if (leaf.startsWith('o1-mini')) return 'o1-mini'
  if (/^o1(?:-\d{4}-\d{2}-\d{2})?$/.test(leaf)) return 'o1'
  if (leaf.startsWith('gemini-2.5-pro')) return 'gemini-2.5-pro'
  if (leaf.startsWith('gemini-2.5-flash')) return 'gemini-2.5-flash'
  if (leaf.startsWith('gemini-2.0-flash')) return 'gemini-2.0-flash'

  return lower
}

/**
 * Resolves any provider/overridden model string to its canonical short name.
 */
export function getCanonicalName(fullModelName: string): ModelShortName {
  const unoverridden = resolveOverriddenModel(fullModelName)
  return firstPartyNameToCanonical(unoverridden)
}

/**
 * Returns the default Opus model ID for the active provider.
 */
export function getDefaultOpusModel(): string {
  return process.env.ANTHROPIC_DEFAULT_OPUS_MODEL || getModelStrings().opus46
}

/**
 * Returns the default Sonnet model ID for the active provider.
 */
export function getDefaultSonnetModel(): string {
  if (process.env.ANTHROPIC_DEFAULT_SONNET_MODEL) {
    return process.env.ANTHROPIC_DEFAULT_SONNET_MODEL
  }
  const strings = getModelStrings()
  const provider = getApiProvider()
  return provider === 'bedrock' ||
    provider === 'vertex' ||
    provider === 'foundry'
    ? strings.sonnet45
    : strings.sonnet46
}

/**
 * Returns the default Haiku model ID for the active provider.
 */
export function getDefaultHaikuModel(): string {
  return process.env.ANTHROPIC_DEFAULT_HAIKU_MODEL || getModelStrings().haiku45
}

/**
 * Returns the small/fast model ID (used for lightweight auxiliary calls).
 */
export function getSmallFastModel(): string {
  const provider = getApiProvider()
  if (!isAnthropicProvider(provider)) {
    switch (provider) {
      case 'openai':
        return nonEmptyEnv(process.env.OPENAI_SMALL_FAST_MODEL) || 'gpt-4.1-mini'
      case 'gemini':
        return (
          nonEmptyEnv(process.env.GEMINI_SMALL_FAST_MODEL) || 'gemini-2.5-flash'
        )
      case 'openrouter':
        return (
          nonEmptyEnv(process.env.OPENROUTER_SMALL_FAST_MODEL) ||
          'openai/gpt-4.1-mini'
        )
      case 'ollama': {
        const userLocal = getConcreteLocalUserModelSetting()
        return (
          nonEmptyEnv(process.env.OLLAMA_SMALL_FAST_MODEL) ||
          nonEmptyEnv(process.env.OLLAMA_MODEL) ||
          userLocal ||
          'ollama:qwen2.5-coder:7b'
        )
      }
      case 'lmstudio':
      case 'vllm':
      case 'local': {
        const userLocal = getConcreteLocalUserModelSetting()
        return (
          nonEmptyEnv(process.env.COPILOT_CLI_LOCAL_MODEL) ||
          userLocal ||
          `${provider}:default`
        )
      }
    }
  }
  return process.env.ANTHROPIC_SMALL_FAST_MODEL || getDefaultHaikuModel()
}

function isAbstractTierAlias(modelSpec: string): boolean {
  const withoutSuffix = modelSpec.replace(/\[(1|2)m\]/gi, '').trim().toLowerCase()
  return ABSTRACT_TIER_ALIASES.has(withoutSuffix)
}

function getConcreteLocalUserModelSetting(): string | undefined {
  const raw = getUserSpecifiedModelSetting()?.trim()
  if (!raw || isAbstractTierAlias(raw)) {
    return undefined
  }
  return raw
}

/**
 * Resolves a vendor-neutral capability tier (`fast`, `balanced`, `reasoning`)
 * to the active provider's concrete model ID. Local single-model servers reuse
 * the active/parent model across all tiers so auxiliary calls never request a
 * non-existent secondary model.
 */
export function resolveProviderTierModel(
  tier: ModelTier,
  parentModel?: string,
): string {
  const provider = getApiProvider()
  if (isAnthropicProvider(provider)) {
    switch (tier) {
      case 'fast':
        return getSmallFastModel()
      case 'balanced':
        return getDefaultSonnetModel()
      case 'reasoning':
        return getDefaultOpusModel()
    }
  }

  if (isLocalProvider(provider)) {
    const trimmedParent = parentModel?.trim()
    const concreteParent =
      trimmedParent && !isAbstractTierAlias(trimmedParent)
        ? trimmedParent
        : undefined
    return (
      concreteParent ||
      getConcreteLocalUserModelSetting() ||
      getDefaultMainLoopModelSetting()
    )
  }

  switch (provider) {
    case 'openai':
      switch (tier) {
        case 'fast':
          return getSmallFastModel()
        case 'balanced':
          return nonEmptyEnv(process.env.OPENAI_MODEL) || 'gpt-4.1'
        case 'reasoning':
          return nonEmptyEnv(process.env.OPENAI_REASONING_MODEL) || 'o3'
      }
      break
    case 'gemini':
      switch (tier) {
        case 'fast':
          return getSmallFastModel()
        case 'balanced':
          return nonEmptyEnv(process.env.GEMINI_MODEL) || 'gemini-2.5-pro'
        case 'reasoning':
          return (
            nonEmptyEnv(process.env.GEMINI_REASONING_MODEL) || 'gemini-2.5-pro'
          )
      }
      break
    case 'openrouter':
      switch (tier) {
        case 'fast':
          return getSmallFastModel()
        case 'balanced':
          return getDefaultMainLoopModelSetting()
        case 'reasoning':
          return (
            nonEmptyEnv(process.env.OPENROUTER_REASONING_MODEL) ||
            'deepseek/deepseek-r1'
          )
      }
      break
    default:
      break
  }

  return getDefaultMainLoopModelSetting()
}

/**
 * Returns the highest-capability model ID (`best` alias target).
 */
export function getBestModel(): string {
  const provider = getApiProvider()
  if (!isAnthropicProvider(provider)) {
    return getDefaultMainLoopModelSetting()
  }
  return getDefaultOpusModel()
}

/**
 * Returns true if Opus 1M context is automatically merged for eligible 1P plans.
 */
export function isOpus1mMergeEnabled(): boolean {
  if (is1mContextDisabled()) {
    return false
  }
  if (isProSubscriber()) {
    return false
  }
  if (getApiProvider() !== 'firstParty') {
    return false
  }
  if (isClaudeAiSubscriber() && getSubscriptionType() === null) {
    return false
  }
  return true
}

/**
 * Returns true if `model` targets a non-custom Opus model.
 */
export function isNonCustomOpusModel(model: string): boolean {
  const lower = normalizeModelStringForApi(model).toLowerCase()
  return lower === 'opus' || lower.includes('claude-opus-')
}

/**
 * Parses a user-supplied model string or alias (including `[1m]` suffixes,
 * `opusplan`, and multi-vendor aliases) into a concrete provider model string.
 */
export function parseUserSpecifiedModel(input: string): string {
  const trimmed = input.trim()
  if (!trimmed) {
    return getDefaultMainLoopModel()
  }

  const wants1m = has1mContext(trimmed)
  const withoutSuffix = trimmed.replace(/\[1m\]/gi, '').trim()
  const lower = withoutSuffix.toLowerCase()
  const suffix = wants1m ? '[1m]' : ''

  const provider = getApiProvider()
  const anthropicFamily = isAnthropicProvider(provider)

  switch (lower) {
    case 'fast':
      return `${resolveProviderTierModel('fast')}${suffix}`
    case 'balanced':
      return `${resolveProviderTierModel('balanced')}${suffix}`
    case 'reasoning':
      return `${resolveProviderTierModel('reasoning')}${suffix}`
    case 'opusplan':
      return `${anthropicFamily ? getDefaultSonnetModel() : resolveProviderTierModel('balanced')}${suffix}`
    case 'sonnet':
      return `${anthropicFamily ? getDefaultSonnetModel() : resolveProviderTierModel('balanced')}${suffix}`
    case 'haiku':
      return `${anthropicFamily ? getDefaultHaikuModel() : resolveProviderTierModel('fast')}${suffix}`
    case 'opus':
      return `${anthropicFamily ? getDefaultOpusModel() : resolveProviderTierModel('reasoning')}${suffix}`
    case 'best':
      return `${getBestModel()}${suffix}`
    case 'gpt4':
      return `gpt-4.1${suffix}`
    case 'gpt4o':
      return `gpt-4o${suffix}`
    case 'o3':
      return `o3${suffix}`
    case 'o4-mini':
      return `o4-mini${suffix}`
    case 'gemini':
      return `${nonEmptyEnv(process.env.GEMINI_MODEL) || 'gemini-2.5-pro'}${suffix}`
    case 'gemini-pro':
      return `gemini-2.5-pro${suffix}`
    case 'gemini-flash':
      return `gemini-2.5-flash${suffix}`
    case 'ollama':
      return `${nonEmptyEnv(process.env.OLLAMA_MODEL) || 'ollama:qwen2.5-coder:7b'}${suffix}`
    case 'local':
      return `${nonEmptyEnv(process.env.COPILOT_CLI_LOCAL_MODEL) || 'local:default'}${suffix}`
    default:
      break
  }

  const antModel = resolveAntModel(withoutSuffix)
  if (antModel) {
    return `${antModel.id}${suffix}`
  }

  if (
    getApiProvider() === 'firstParty' &&
    !isEnvTruthy(process.env.COPILOT_CLI_DISABLE_LEGACY_MODEL_REMAP) &&
    LEGACY_1P_OPUS_IDS.has(lower)
  ) {
    return `${getDefaultOpusModel()}${suffix}`
  }

  // Preserve original casing for custom/Foundry deployment IDs while normalizing [1m]
  return `${withoutSuffix}${suffix}`
}

/**
 * Returns the raw user-specified model setting from override > env > settings,
 * filtered through `isModelAllowed`.
 */
export function getUserSpecifiedModelSetting(): string | undefined {
  const override = getMainLoopModelOverride()
  const candidate =
    (override !== undefined && override !== null ? override : undefined) ??
    nonEmptyEnv(process.env.COPILOT_CLI_MODEL) ??
    nonEmptyEnv(process.env.ANTHROPIC_MODEL) ??
    getInitialSettings().model

  if (!candidate) {
    return undefined
  }
  if (!isModelAllowed(candidate)) {
    return undefined
  }
  return candidate
}

/**
 * Computes the default main-loop model setting based on account tier and provider.
 */
export function getDefaultMainLoopModelSetting(): string {
  const provider = getApiProvider()
  if (!isAnthropicProvider(provider)) {
    switch (provider) {
      case 'openai':
        return nonEmptyEnv(process.env.OPENAI_MODEL) || 'gpt-4.1'
      case 'gemini':
        return nonEmptyEnv(process.env.GEMINI_MODEL) || 'gemini-2.5-pro'
      case 'openrouter':
        return nonEmptyEnv(process.env.OPENROUTER_MODEL) || 'openai/gpt-4.1'
      case 'ollama':
        return (
          nonEmptyEnv(process.env.OLLAMA_MODEL) || 'ollama:qwen2.5-coder:7b'
        )
      case 'lmstudio':
      case 'vllm':
      case 'local':
        return (
          nonEmptyEnv(process.env.COPILOT_CLI_LOCAL_MODEL) ||
          `${provider}:default`
        )
    }
  }

  if (process.env.USER_TYPE === 'ant') {
    const antDefault = getAntModelOverrideConfig()?.defaultModel
    if (antDefault) {
      return antDefault
    }
    return `${getDefaultOpusModel()}${is1mContextDisabled() ? '' : '[1m]'}`
  }

  if (isMaxSubscriber() || isTeamPremiumSubscriber()) {
    return `${getDefaultOpusModel()}${isOpus1mMergeEnabled() ? '[1m]' : ''}`
  }

  return getDefaultSonnetModel()
}

/**
 * Resolves the default main-loop model ID.
 */
export function getDefaultMainLoopModel(): string {
  return parseUserSpecifiedModel(getDefaultMainLoopModelSetting())
}

/**
 * Resolves the active main-loop model ID (respecting override, env, settings,
 * allowlist, and tier default).
 */
export function getMainLoopModel(): string {
  const userSetting = getUserSpecifiedModelSetting()
  const resolved = userSetting
    ? parseUserSpecifiedModel(userSetting)
    : getDefaultMainLoopModel()
  setInitialMainLoopModel(resolved)
  return resolved
}

/**
 * Resolves the per-turn runtime model, handling `opusplan` plan-mode switching
 * (uses Opus in plan mode while under 200k tokens, Sonnet otherwise) and `haiku`
 * plan-mode promotion to Sonnet.
 */
export function getRuntimeMainLoopModel({
  permissionMode,
  mainLoopModel,
  exceeds200kTokens = false,
}: {
  permissionMode: PermissionMode
  mainLoopModel: string
  exceeds200kTokens?: boolean
}): string {
  const userSetting = getUserSpecifiedModelSetting()?.toLowerCase()
  const normalizedMain = mainLoopModel.trim().toLowerCase()
  const anthropicFamily = isAnthropicProvider(getApiProvider())
  if (userSetting === 'opusplan' || normalizedMain === 'opusplan') {
    if (permissionMode === 'plan' && !exceeds200kTokens) {
      return anthropicFamily
        ? getDefaultOpusModel()
        : resolveProviderTierModel('reasoning')
    }
    return normalizedMain === 'opusplan'
      ? anthropicFamily
        ? getDefaultSonnetModel()
        : resolveProviderTierModel('balanced')
      : mainLoopModel
  }
  if (
    (userSetting === 'haiku' || normalizedMain === 'haiku') &&
    permissionMode === 'plan'
  ) {
    return anthropicFamily
      ? getDefaultSonnetModel()
      : resolveProviderTierModel('balanced')
  }
  return mainLoopModel
}

/**
 * Resolves a skill's model override, inheriting `[1m]` from `currentModel` when
 * the target model supports 1M context.
 */
export function resolveSkillModelOverride(
  skillModel: string,
  currentModel: string,
): string {
  const parsed = parseUserSpecifiedModel(skillModel)
  if (
    has1mContext(currentModel) &&
    !has1mContext(parsed) &&
    modelSupports1m(parsed)
  ) {
    return `${parsed}[1m]`
  }
  return parsed
}

function formatLocalProviderDisplayName(
  provider: ApiProvider,
  modelId: string,
): string {
  switch (provider) {
    case 'ollama':
      return `Ollama (${modelId})`
    case 'lmstudio':
      return `LM Studio (${modelId})`
    case 'vllm':
      return `vLLM (${modelId})`
    case 'local':
      return `Local (${modelId})`
    default:
      return modelId
  }
}

/**
 * Returns the public marketing name for a model (e.g. `"Claude Opus 4.6"`,
 * `"GPT-4.1"`, `"Gemini 2.5 Pro"`, `"Ollama (qwen2.5-coder:7b)"`).
 */
export function getMarketingNameForModel(model: string): string {
  const withoutSuffix = model.replace(/\[(1|2)m\]/gi, '').trim()
  const parsed = parseProviderModelSpec(withoutSuffix)
  if (
    parsed.explicitProvider === 'ollama' ||
    parsed.explicitProvider === 'lmstudio' ||
    parsed.explicitProvider === 'vllm' ||
    parsed.explicitProvider === 'local'
  ) {
    return formatLocalProviderDisplayName(
      parsed.explicitProvider,
      parsed.modelId,
    )
  }

  const canonical = getCanonicalName(model)
  switch (canonical) {
    case 'claude-opus-4-6':
      return 'Claude Opus 4.6'
    case 'claude-opus-4-5':
      return 'Claude Opus 4.5'
    case 'claude-opus-4-1':
      return 'Claude Opus 4.1'
    case 'claude-opus-4':
      return 'Claude Opus 4'
    case 'claude-sonnet-4-6':
      return 'Claude Sonnet 4.6'
    case 'claude-sonnet-4-5':
      return 'Claude Sonnet 4.5'
    case 'claude-sonnet-4':
      return 'Claude Sonnet 4'
    case 'claude-3-7-sonnet':
      return 'Claude 3.7 Sonnet'
    case 'claude-3-5-sonnet':
      return 'Claude 3.5 Sonnet'
    case 'claude-haiku-4-5':
      return 'Claude Haiku 4.5'
    case 'claude-3-5-haiku':
      return 'Claude 3.5 Haiku'
    case 'gpt-4.1':
      return 'GPT-4.1'
    case 'gpt-4.1-mini':
      return 'GPT-4.1 Mini'
    case 'gpt-4.1-nano':
      return 'GPT-4.1 Nano'
    case 'gpt-4o':
      return 'GPT-4o'
    case 'gpt-4o-mini':
      return 'GPT-4o Mini'
    case 'o1':
      return 'OpenAI o1'
    case 'o1-mini':
      return 'OpenAI o1-mini'
    case 'o3':
      return 'OpenAI o3'
    case 'o3-mini':
      return 'OpenAI o3-mini'
    case 'o4-mini':
      return 'OpenAI o4-mini'
    case 'gemini-2.5-pro':
      return 'Gemini 2.5 Pro'
    case 'gemini-2.5-flash':
      return 'Gemini 2.5 Flash'
    case 'gemini-2.0-flash':
      return 'Gemini 2.0 Flash'
    default: {
      const resolved = resolveProviderForModel(model)
      if (resolved.isLocal && resolved.modelId) {
        return formatLocalProviderDisplayName(
          resolved.provider,
          resolved.modelId,
        )
      }
      return normalizeModelStringForApi(model)
    }
  }
}

/**
 * Returns a concise public model name (e.g. `"Opus 4.6"`, `"Sonnet 4.6 (1M context)"`).
 */
export function getPublicModelName(model: string): string {
  const marketing = getMarketingNameForModel(model).replace(/^Claude\s+/, '')
  return has1mContext(model) ? `${marketing} (1M context)` : marketing
}

/**
 * Formats a model name for UI/diagnostic display.
 */
export function renderModelName(model: string): string {
  return getPublicModelName(model)
}

/**
 * Alias for `renderModelName` for model display strings.
 */
export function getPublicModelDisplayName(model: string): string {
  return getPublicModelName(model)
}

/**
 * Formats a model string for CLI/SDK output.
 */
export function modelDisplayString(model: string | null): string {
  if (!model) {
    return renderModelName(getDefaultMainLoopModel())
  }
  return renderModelName(parseUserSpecifiedModel(model))
}

/**
 * Returns a pricing suffix note for Opus 4.6 display (e.g. fast mode).
 */
export function getOpus46PricingSuffix(fastMode: boolean): string {
  return fastMode ? ' ($30/$150 per Mtok)' : ' ($5/$25 per Mtok)'
}
