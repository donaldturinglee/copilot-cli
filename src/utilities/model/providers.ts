/**
 * Multi-vendor LLM API provider detection, runtime overrides, `provider:model`
 * specification parsing, base URL / API key resolution, and protocol routing.
 */

import {
  getApiBaseUrlOverrideState,
  getProviderOverrideState,
  setApiBaseUrlOverrideState,
  setProviderOverrideState,
} from '../../bootstrap/state.js'
import { isEnvTruthy } from '../env_utils.js'
import { getInitialSettings } from '../settings/settings.js'

export type ApiProvider =
  | 'firstParty'
  | 'bedrock'
  | 'vertex'
  | 'foundry'
  | 'openai'
  | 'openrouter'
  | 'gemini'
  | 'ollama'
  | 'lmstudio'
  | 'vllm'
  | 'local'

export type ProtocolFamily =
  | 'anthropic-messages'
  | 'openai-chat'
  | 'gemini-generate-content'

export interface ParsedProviderModelSpec {
  explicitProvider: ApiProvider | null
  modelId: string
}

export interface ResolvedProviderModel {
  provider: ApiProvider
  modelId: string
  isAnthropicFamily: boolean
  isLocal: boolean
  protocolFamily: ProtocolFamily
  baseUrl: string
  apiKey: string | undefined
  requiresApiKey: boolean
}

/**
 * Sets an in-memory CLI/runtime provider override.
 */
export function setProviderOverride(provider: string | undefined): void {
  if (provider === undefined || provider.trim() === '') {
    setProviderOverrideState(undefined)
    return
  }
  setProviderOverrideState(normalizeProviderId(provider) ?? undefined)
}

/**
 * Returns the active runtime provider override, if any.
 */
export function getProviderOverride(): ApiProvider | undefined {
  return getProviderOverrideState() as ApiProvider | undefined
}

/**
 * Sets an in-memory CLI/runtime API base URL override.
 */
export function setApiBaseUrlOverride(baseUrl: string | undefined): void {
  setApiBaseUrlOverrideState(nonEmpty(baseUrl))
}

/**
 * Returns the active runtime API base URL override, if any.
 */
export function getApiBaseUrlOverride(): string | undefined {
  return getApiBaseUrlOverrideState()
}

/**
 * Clears runtime provider and base URL overrides (for unit tests).
 */
export function resetProviderOverridesForTesting(): void {
  setProviderOverrideState(undefined)
  setApiBaseUrlOverrideState(undefined)
}

function nonEmpty(value: string | undefined | null): string | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function stripTrailingSlash(url: string): string {
  return url.trim().replace(/\/+$/, '')
}

function normalizeOllamaBaseUrl(rawUrl: string): string {
  let normalized = stripTrailingSlash(rawUrl)
  if (!/^https?:\/\//i.test(normalized)) {
    normalized = `http://${normalized}`
  }
  normalized = normalized.replace(/\/api$/i, '')
  if (!/\/v1$/i.test(normalized)) {
    normalized = `${normalized}/v1`
  }
  return normalized
}

function getSettingsRecord(): Record<string, unknown> {
  try {
    return (getInitialSettings() ?? {}) as Record<string, unknown>
  } catch {
    return {}
  }
}

function getSettingsProviderField(
  provider: ApiProvider,
  field: 'baseUrl' | 'apiKey',
): string | undefined {
  const settings = getSettingsRecord()
  const providers = settings.providers
  if (!providers || typeof providers !== 'object' || Array.isArray(providers)) {
    return undefined
  }
  const entry = (providers as Record<string, unknown>)[provider]
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    return undefined
  }
  const value = (entry as Record<string, unknown>)[field]
  return typeof value === 'string' ? nonEmpty(value) : undefined
}

/**
 * Normalizes a provider identifier string or alias to a canonical `ApiProvider`,
 * returning `null` if unrecognized.
 */
export function normalizeProviderId(
  raw: string | undefined | null,
): ApiProvider | null {
  const cleaned = nonEmpty(raw)?.toLowerCase()
  if (!cleaned) {
    return null
  }
  switch (cleaned) {
    case 'anthropic':
    case '1p':
    case 'firstparty':
    case 'first-party':
      return 'firstParty'
    case 'bedrock':
      return 'bedrock'
    case 'vertex':
      return 'vertex'
    case 'foundry':
      return 'foundry'
    case 'openai':
      return 'openai'
    case 'openrouter':
      return 'openrouter'
    case 'gemini':
    case 'google':
      return 'gemini'
    case 'ollama':
      return 'ollama'
    case 'lmstudio':
    case 'lm-studio':
      return 'lmstudio'
    case 'vllm':
      return 'vllm'
    case 'local':
    case 'llamacpp':
    case 'llama.cpp':
      return 'local'
    default:
      return null
  }
}

/**
 * Returns true if `provider` speaks the Anthropic Messages protocol family
 * (`firstParty`, `bedrock`, `vertex`, `foundry`).
 */
export function isAnthropicProvider(provider: ApiProvider): boolean {
  return (
    provider === 'firstParty' ||
    provider === 'bedrock' ||
    provider === 'vertex' ||
    provider === 'foundry'
  )
}

/**
 * Returns true if `provider` targets a local / self-hosted inference server
 * (`ollama`, `lmstudio`, `vllm`, `local`).
 */
export function isLocalProvider(provider: ApiProvider): boolean {
  return (
    provider === 'ollama' ||
    provider === 'lmstudio' ||
    provider === 'vllm' ||
    provider === 'local'
  )
}

function getActiveAnthropicProvider(): ApiProvider {
  if (isEnvTruthy(process.env.COPILOT_CLI_USE_BEDROCK)) {
    return 'bedrock'
  }
  if (isEnvTruthy(process.env.COPILOT_CLI_USE_VERTEX)) {
    return 'vertex'
  }
  if (isEnvTruthy(process.env.COPILOT_CLI_USE_FOUNDRY)) {
    return 'foundry'
  }
  return 'firstParty'
}

/**
 * Resolves the active API provider from runtime overrides, explicit configuration,
 * Anthropic cloud flags, or non-Anthropic credential auto-detection.
 */
export function getApiProvider(): ApiProvider {
  const activeOverride = getProviderOverride()
  if (activeOverride !== undefined) {
    return activeOverride
  }

  const envProvider = normalizeProviderId(process.env.COPILOT_CLI_PROVIDER)
  if (envProvider !== null) {
    return envProvider
  }

  const rawSettingsProvider = getSettingsRecord().provider
  const settingsProvider =
    typeof rawSettingsProvider === 'string'
      ? normalizeProviderId(rawSettingsProvider)
      : null
  if (settingsProvider !== null) {
    return settingsProvider
  }

  if (isEnvTruthy(process.env.COPILOT_CLI_USE_BEDROCK)) {
    return 'bedrock'
  }
  if (isEnvTruthy(process.env.COPILOT_CLI_USE_VERTEX)) {
    return 'vertex'
  }
  if (isEnvTruthy(process.env.COPILOT_CLI_USE_FOUNDRY)) {
    return 'foundry'
  }

  const hasAnthropicEnv = Boolean(
    nonEmpty(process.env.ANTHROPIC_API_KEY) ||
      nonEmpty(process.env.ANTHROPIC_AUTH_TOKEN) ||
      nonEmpty(process.env.ANTHROPIC_BASE_URL),
  )

  if (!hasAnthropicEnv) {
    if (nonEmpty(process.env.OPENAI_API_KEY)) {
      return 'openai'
    }
    if (
      nonEmpty(process.env.GEMINI_API_KEY) ||
      nonEmpty(process.env.GOOGLE_API_KEY)
    ) {
      return 'gemini'
    }
    if (nonEmpty(process.env.OPENROUTER_API_KEY)) {
      return 'openrouter'
    }
    if (
      nonEmpty(process.env.OLLAMA_HOST) ||
      nonEmpty(process.env.OLLAMA_BASE_URL)
    ) {
      return 'ollama'
    }
    if (nonEmpty(process.env.LMSTUDIO_BASE_URL)) {
      return 'lmstudio'
    }
    if (nonEmpty(process.env.VLLM_BASE_URL)) {
      return 'vllm'
    }
    if (nonEmpty(process.env.COPILOT_CLI_LOCAL_BASE_URL)) {
      return 'local'
    }
  }

  return 'firstParty'
}

/**
 * Parses an optional leading `<provider>:<model>` prefix without mangling
 * colon-bearing model tags (`qwen2.5-coder:32b`) or Bedrock `:0` ARNs.
 */
export function parseProviderModelSpec(
  rawModel: string,
): ParsedProviderModelSpec {
  const trimmed = rawModel.trim()
  const colonIdx = trimmed.indexOf(':')
  if (colonIdx <= 0) {
    return { explicitProvider: null, modelId: trimmed }
  }
  const prefix = trimmed.slice(0, colonIdx)
  const rest = trimmed.slice(colonIdx + 1).trim()
  const explicitProvider = normalizeProviderId(prefix)
  if (explicitProvider !== null && rest.length > 0) {
    return { explicitProvider, modelId: rest }
  }
  return { explicitProvider: null, modelId: trimmed }
}

/**
 * Resolves the HTTP base URL for `provider`.
 */
export function getProviderBaseUrl(provider: ApiProvider): string {
  const override = getApiBaseUrlOverride()
  if (override) {
    return stripTrailingSlash(override)
  }

  const globalEnvUrl = nonEmpty(process.env.COPILOT_CLI_API_BASE_URL)
  if (globalEnvUrl) {
    return stripTrailingSlash(globalEnvUrl)
  }

  switch (provider) {
    case 'firstParty': {
      const envUrl = nonEmpty(process.env.ANTHROPIC_BASE_URL)
      if (envUrl) return stripTrailingSlash(envUrl)
      break
    }
    case 'bedrock': {
      const envUrl = nonEmpty(process.env.ANTHROPIC_BEDROCK_BASE_URL)
      if (envUrl) return stripTrailingSlash(envUrl)
      break
    }
    case 'vertex': {
      const envUrl = nonEmpty(process.env.ANTHROPIC_VERTEX_BASE_URL)
      if (envUrl) return stripTrailingSlash(envUrl)
      break
    }
    case 'foundry': {
      const envUrl = nonEmpty(process.env.ANTHROPIC_FOUNDRY_BASE_URL)
      if (envUrl) return stripTrailingSlash(envUrl)
      break
    }
    case 'openai': {
      const envUrl = nonEmpty(process.env.OPENAI_BASE_URL)
      if (envUrl) return stripTrailingSlash(envUrl)
      break
    }
    case 'openrouter': {
      const envUrl = nonEmpty(process.env.OPENROUTER_BASE_URL)
      if (envUrl) return stripTrailingSlash(envUrl)
      break
    }
    case 'gemini': {
      const envUrl = nonEmpty(process.env.GEMINI_BASE_URL)
      if (envUrl) return stripTrailingSlash(envUrl)
      break
    }
    case 'ollama': {
      const ollamaEnv =
        nonEmpty(process.env.OLLAMA_BASE_URL) ??
        nonEmpty(process.env.OLLAMA_HOST)
      if (ollamaEnv) return normalizeOllamaBaseUrl(ollamaEnv)
      break
    }
    case 'lmstudio': {
      const envUrl = nonEmpty(process.env.LMSTUDIO_BASE_URL)
      if (envUrl) return stripTrailingSlash(envUrl)
      break
    }
    case 'vllm': {
      const envUrl = nonEmpty(process.env.VLLM_BASE_URL)
      if (envUrl) return stripTrailingSlash(envUrl)
      break
    }
    case 'local': {
      const envUrl = nonEmpty(process.env.COPILOT_CLI_LOCAL_BASE_URL)
      if (envUrl) return stripTrailingSlash(envUrl)
      break
    }
  }

  const settingsUrl = getSettingsProviderField(provider, 'baseUrl')
  if (settingsUrl) {
    return provider === 'ollama'
      ? normalizeOllamaBaseUrl(settingsUrl)
      : stripTrailingSlash(settingsUrl)
  }

  switch (provider) {
    case 'openai':
      return 'https://api.openai.com/v1'
    case 'openrouter':
      return 'https://openrouter.ai/api/v1'
    case 'gemini':
      return 'https://generativelanguage.googleapis.com/v1beta'
    case 'ollama':
      return 'http://127.0.0.1:11434/v1'
    case 'lmstudio':
      return 'http://127.0.0.1:1234/v1'
    case 'vllm':
      return 'http://127.0.0.1:8000/v1'
    case 'local':
      return 'http://127.0.0.1:8080/v1'
    case 'bedrock':
      return `https://bedrock-runtime.${nonEmpty(process.env.AWS_REGION) ?? 'us-east-1'}.amazonaws.com`
    case 'vertex':
      return `https://${nonEmpty(process.env.CLOUD_ML_REGION) ?? 'us-east5'}-aiplatform.googleapis.com`
    case 'foundry': {
      const resource = nonEmpty(process.env.ANTHROPIC_FOUNDRY_RESOURCE)
      return resource
        ? `https://${resource}.services.ai.azure.com`
        : 'https://models.inference.ai.azure.com'
    }
    case 'firstParty':
      return 'https://api.anthropic.com'
  }
}

/**
 * Resolves the API key or bearer token for `provider`, if configured.
 */
export function getProviderApiKey(provider: ApiProvider): string | undefined {
  let providerSpecific: string | undefined
  switch (provider) {
    case 'firstParty':
      providerSpecific =
        nonEmpty(process.env.ANTHROPIC_API_KEY) ??
        nonEmpty(process.env.ANTHROPIC_AUTH_TOKEN)
      break
    case 'foundry':
      providerSpecific = nonEmpty(process.env.ANTHROPIC_FOUNDRY_API_KEY)
      break
    case 'bedrock':
      providerSpecific = nonEmpty(process.env.AWS_BEARER_TOKEN_BEDROCK)
      break
    case 'vertex':
      providerSpecific = undefined
      break
    case 'openai':
      providerSpecific = nonEmpty(process.env.OPENAI_API_KEY)
      break
    case 'openrouter':
      providerSpecific = nonEmpty(process.env.OPENROUTER_API_KEY)
      break
    case 'gemini':
      providerSpecific =
        nonEmpty(process.env.GEMINI_API_KEY) ??
        nonEmpty(process.env.GOOGLE_API_KEY)
      break
    case 'ollama':
      providerSpecific = nonEmpty(process.env.OLLAMA_API_KEY)
      break
    case 'lmstudio':
      providerSpecific = nonEmpty(process.env.LMSTUDIO_API_KEY)
      break
    case 'vllm':
      providerSpecific = nonEmpty(process.env.VLLM_API_KEY)
      break
    case 'local':
      providerSpecific = nonEmpty(process.env.COPILOT_CLI_LOCAL_API_KEY)
      break
  }

  return (
    providerSpecific ??
    getSettingsProviderField(provider, 'apiKey') ??
    nonEmpty(process.env.COPILOT_CLI_API_KEY)
  )
}

/**
 * Returns true if `provider` is ready to authenticate (always true for local
 * providers; checks API keys or cloud IAM flags for hosted providers).
 */
export function hasProviderCredentials(provider: ApiProvider): boolean {
  if (isLocalProvider(provider)) {
    return true
  }
  if (getProviderApiKey(provider)) {
    return true
  }
  switch (provider) {
    case 'bedrock':
      return Boolean(
        nonEmpty(process.env.AWS_ACCESS_KEY_ID) ||
          nonEmpty(process.env.AWS_PROFILE) ||
          nonEmpty(process.env.AWS_ROLE_ARN) ||
          nonEmpty(process.env.AWS_WEB_IDENTITY_TOKEN_FILE) ||
          isEnvTruthy(process.env.COPILOT_CLI_USE_BEDROCK) ||
          isEnvTruthy(process.env.COPILOT_CLI_SKIP_BEDROCK_AUTH),
      )
    case 'vertex':
      return Boolean(
        nonEmpty(process.env.GOOGLE_APPLICATION_CREDENTIALS) ||
          nonEmpty(process.env.ANTHROPIC_VERTEX_PROJECT_ID) ||
          nonEmpty(process.env.GOOGLE_CLOUD_PROJECT) ||
          nonEmpty(process.env.GCLOUD_PROJECT) ||
          isEnvTruthy(process.env.COPILOT_CLI_USE_VERTEX) ||
          isEnvTruthy(process.env.COPILOT_CLI_SKIP_VERTEX_AUTH),
      )
    case 'foundry':
      return Boolean(
        nonEmpty(process.env.AZURE_CLIENT_ID) ||
          nonEmpty(process.env.ANTHROPIC_FOUNDRY_RESOURCE) ||
          isEnvTruthy(process.env.COPILOT_CLI_USE_FOUNDRY) ||
          isEnvTruthy(process.env.COPILOT_CLI_SKIP_FOUNDRY_AUTH),
      )
    case 'firstParty':
      return Boolean(nonEmpty(getSettingsRecord().apiKeyHelper as string | undefined))
    default:
      return false
  }
}

function getProtocolFamily(provider: ApiProvider): ProtocolFamily {
  if (isAnthropicProvider(provider)) {
    return 'anthropic-messages'
  }
  if (provider === 'gemini') {
    return 'gemini-generate-content'
  }
  return 'openai-chat'
}

function providerRequiresApiKey(provider: ApiProvider): boolean {
  if (isLocalProvider(provider)) {
    return false
  }
  if (
    provider === 'bedrock' ||
    provider === 'vertex' ||
    provider === 'foundry'
  ) {
    return false
  }
  return true
}

function inferProviderFromBareModel(
  bareModelId: string,
  activeProvider: ApiProvider,
): ApiProvider {
  const lower = bareModelId.toLowerCase()
  if (!lower) {
    return activeProvider
  }

  if (
    lower.startsWith('claude-') ||
    lower.startsWith('anthropic.') ||
    /^(?:[a-z]{2}|global)\.anthropic\./.test(lower)
  ) {
    return isAnthropicProvider(activeProvider)
      ? activeProvider
      : getActiveAnthropicProvider()
  }

  if (
    lower.startsWith('gpt-') ||
    lower.startsWith('chatgpt-') ||
    /^o[134](?:$|-)/.test(lower)
  ) {
    if (activeProvider === 'openrouter' || isLocalProvider(activeProvider)) {
      return activeProvider
    }
    return 'openai'
  }

  if (lower.startsWith('gemini-')) {
    if (activeProvider === 'openrouter') {
      return activeProvider
    }
    return 'gemini'
  }

  return activeProvider
}

/**
 * Resolves the target provider, bare API model ID, wire protocol family,
 * endpoint base URL, and credentials for `rawModel`.
 */
export function resolveProviderForModel(
  rawModel?: string,
): ResolvedProviderModel {
  const activeProvider = getApiProvider()
  if (!rawModel || !rawModel.trim()) {
    return {
      provider: activeProvider,
      modelId: '',
      isAnthropicFamily: isAnthropicProvider(activeProvider),
      isLocal: isLocalProvider(activeProvider),
      protocolFamily: getProtocolFamily(activeProvider),
      baseUrl: getProviderBaseUrl(activeProvider),
      apiKey: getProviderApiKey(activeProvider),
      requiresApiKey: providerRequiresApiKey(activeProvider),
    }
  }

  const parsed = parseProviderModelSpec(rawModel)
  const bareModelId = parsed.modelId.replace(/\[(1|2)m\]/gi, '').trim()
  const provider =
    parsed.explicitProvider ??
    inferProviderFromBareModel(bareModelId, activeProvider)

  return {
    provider,
    modelId: bareModelId,
    isAnthropicFamily: isAnthropicProvider(provider),
    isLocal: isLocalProvider(provider),
    protocolFamily: getProtocolFamily(provider),
    baseUrl: getProviderBaseUrl(provider),
    apiKey: getProviderApiKey(provider),
    requiresApiKey: providerRequiresApiKey(provider),
  }
}

/**
 * Returns true if requests target Anthropic's first-party API host (default or
 * explicit `api.anthropic.com`).
 */
export function isFirstPartyAnthropicBaseUrl(): boolean {
  const baseUrl = process.env.ANTHROPIC_BASE_URL
  if (!baseUrl) {
    return true
  }
  try {
    const host = new URL(baseUrl).host.toLowerCase()
    if (host === 'api.anthropic.com') {
      return true
    }
    if (
      process.env.USER_TYPE === 'ant' &&
      host === 'api-staging.anthropic.com'
    ) {
      return true
    }
    return false
  } catch {
    return false
  }
}
