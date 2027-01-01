import React from 'react'
import { inferProviderForModelOption } from '../../components/model_picker.js'
import type { AppState } from '../../state/app_state_store.js'
import type { Command, LocalJsxCommandContext } from '../../types/command.js'
import {
  setApiBaseUrlOverride,
  setProviderOverride,
} from '../../utilities/model/providers.js'
import { applySettingsChange } from '../../utilities/settings/apply_settings_change.js'
import {
  getInitialSettings,
  updateSettingsForSource,
} from '../../utilities/settings/settings.js'
import type { SettingsJson } from '../../utilities/settings/types.js'
import { makeLocalJsxCommand } from '../registry.js'
import { getCommandRuntime } from '../session_commands.js'
import {
  getProviderCredentialStatus,
  getProviderDefinition,
  normalizeProviderName,
  PROVIDER_DEFINITIONS,
  type ProviderCredentialBadge,
  type ProviderDefinition,
  type ProviderId,
  ProviderPicker,
  type ProviderPickerProps,
  type ProviderSelection,
  resolveProviderEndpoint,
} from './provider_picker.js'

export {
  getProviderCredentialStatus,
  getProviderDefinition,
  normalizeProviderName,
  PROVIDER_DEFINITIONS,
  type ProviderCredentialBadge,
  type ProviderDefinition,
  type ProviderId,
  ProviderPicker,
  type ProviderPickerProps,
  type ProviderSelection,
  resolveProviderEndpoint,
}

export type DiscoveredProviderModel = {
  id: string
  qualifiedId: string
  name?: string
  ownedBy?: string
  sizeBytes?: number
}

export type DiscoverProviderModelsOptions = {
  baseUrl?: string
  apiKey?: string
  env?: Record<string, string | undefined>
  fetchFn?: typeof fetch
  timeoutMs?: number
  signal?: AbortSignal
}

export type DiscoverProviderModelsResult = {
  provider: string
  endpoint: string
  models: DiscoveredProviderModel[]
  error?: string
}

let fetchOverrideForTests: typeof fetch | undefined

export function setProviderFetchForTests(
  fetchFn: typeof fetch | undefined,
): void {
  fetchOverrideForTests = fetchFn
}

function readProviderSettingsFields(settings?: unknown): {
  provider?: string
  apiBaseUrl?: string
} {
  const raw = ((settings ?? getInitialSettings()) ?? {}) as Record<string, unknown>
  return {
    provider:
      typeof raw.provider === 'string' && raw.provider.trim()
        ? raw.provider.trim()
        : undefined,
    apiBaseUrl:
      typeof raw.apiBaseUrl === 'string' && raw.apiBaseUrl.trim()
        ? raw.apiBaseUrl.trim()
        : undefined,
  }
}

export function resolveActiveProviderState(
  context?: LocalJsxCommandContext,
  env: Record<string, string | undefined> = process.env,
): {
  activeProvider: ProviderId
  activeBaseUrl: string
  customBaseUrl?: string
  activeModel: string | null
} {
  const runtime = context ? getCommandRuntime(context) : undefined
  const state = runtime?.getAppState?.()
  const settingsFields = readProviderSettingsFields(state?.settings)
  const activeModel =
    state?.mainLoopModelForSession ?? state?.mainLoopModel ?? null

  const fromEnv = normalizeProviderName(env.COPILOT_CLI_PROVIDER)
  const fromSettings = normalizeProviderName(settingsFields.provider)
  const hasExplicitModelPrefix = Boolean(
    activeModel && /^[a-z0-9_-]+:/i.test(activeModel.trim()),
  )
  const fromModel = activeModel
    ? normalizeProviderName(inferProviderForModelOption(activeModel))
    : null

  const activeProvider: ProviderId = hasExplicitModelPrefix
    ? (fromModel ?? fromEnv ?? fromSettings ?? 'anthropic')
    : (fromEnv ?? fromSettings ?? fromModel ?? 'anthropic')

  const customBaseUrl =
    env.COPILOT_CLI_API_BASE_URL?.trim() || settingsFields.apiBaseUrl

  const activeBaseUrl = resolveProviderEndpoint(activeProvider, {
    activeProvider,
    activeBaseUrl: customBaseUrl,
    env,
  })

  return {
    activeProvider,
    activeBaseUrl,
    customBaseUrl,
    activeModel,
  }
}

function inferCurrentModelFamily(modelId: string | null | undefined): ProviderId {
  if (!modelId || !modelId.trim()) {
    return 'anthropic'
  }
  const inferred = inferProviderForModelOption(modelId)
  return normalizeProviderName(inferred) ?? 'anthropic'
}

function resolveProviderApiKeyValue(
  provider: string,
  env: Record<string, string | undefined>,
): string | undefined {
  const def = getProviderDefinition(provider)
  if (def) {
    for (const envVar of def.apiKeyEnvVars) {
      const value = env[envVar]?.trim()
      if (value) return value
    }
  }
  const fallback = env.COPILOT_CLI_API_KEY?.trim()
  return fallback || undefined
}

function qualifyModelId(provider: string, rawModelId: string): string {
  const trimmed = rawModelId.trim()
  if (provider === 'anthropic') {
    return trimmed.startsWith('anthropic:')
      ? trimmed.slice('anthropic:'.length)
      : trimmed
  }
  const prefix = `${provider}:`
  return trimmed.toLowerCase().startsWith(prefix.toLowerCase())
    ? trimmed
    : `${prefix}${trimmed}`
}

function parseModelsResponsePayload(
  provider: string,
  payload: unknown,
): DiscoveredProviderModel[] {
  if (!payload || typeof payload !== 'object') {
    return []
  }

  const models: DiscoveredProviderModel[] = []
  const seen = new Set<string>()

  const pushModel = (entry: {
    id: string
    name?: string
    ownedBy?: string
    sizeBytes?: number
  }) => {
    const cleanId = entry.id.trim().replace(/^models\//, '')
    if (!cleanId || seen.has(cleanId)) return
    seen.add(cleanId)
    models.push({
      id: cleanId,
      qualifiedId: qualifyModelId(provider, cleanId),
      ...(entry.name ? { name: entry.name } : {}),
      ...(entry.ownedBy ? { ownedBy: entry.ownedBy } : {}),
      ...(typeof entry.sizeBytes === 'number'
        ? { sizeBytes: entry.sizeBytes }
        : {}),
    })
  }

  const record = payload as Record<string, unknown>

  // OpenAI / vLLM / LM Studio / OpenRouter / Anthropic `{ data: [{ id }] }`
  if (Array.isArray(record.data)) {
    for (const item of record.data) {
      if (typeof item === 'string') {
        pushModel({ id: item })
      } else if (item && typeof item === 'object') {
        const obj = item as Record<string, unknown>
        const id =
          typeof obj.id === 'string'
            ? obj.id
            : typeof obj.name === 'string'
              ? obj.name
              : undefined
        if (id) {
          pushModel({
            id,
            name:
              typeof obj.display_name === 'string'
                ? obj.display_name
                : typeof obj.name === 'string'
                  ? obj.name
                  : undefined,
            ownedBy:
              typeof obj.owned_by === 'string' ? obj.owned_by : undefined,
          })
        }
      }
    }
  }

  // Ollama `/api/tags` (`{ models: [{ name, model, size }] }`) or Gemini (`{ models: [{ name }] }`)
  if (Array.isArray(record.models)) {
    for (const item of record.models) {
      if (typeof item === 'string') {
        pushModel({ id: item })
      } else if (item && typeof item === 'object') {
        const obj = item as Record<string, unknown>
        const id =
          typeof obj.name === 'string'
            ? obj.name
            : typeof obj.model === 'string'
              ? obj.model
              : typeof obj.id === 'string'
                ? obj.id
                : undefined
        if (id) {
          pushModel({
            id,
            name:
              typeof obj.displayName === 'string'
                ? obj.displayName
                : typeof obj.name === 'string'
                  ? obj.name
                  : undefined,
            sizeBytes: typeof obj.size === 'number' ? obj.size : undefined,
          })
        }
      }
    }
  }

  if (Array.isArray(payload)) {
    for (const item of payload) {
      if (typeof item === 'string') {
        pushModel({ id: item })
      } else if (item && typeof item === 'object') {
        const obj = item as Record<string, unknown>
        if (typeof obj.id === 'string') {
          pushModel({ id: obj.id })
        } else if (typeof obj.name === 'string') {
          pushModel({ id: obj.name })
        }
      }
    }
  }

  return models
}

function buildProbeCandidateUrls(provider: string, baseUrl: string): string[] {
  const cleanBase = baseUrl.trim().replace(/\/+$/, '')
  const candidates: string[] = []
  const add = (url: string) => {
    if (!candidates.includes(url)) {
      candidates.push(url)
    }
  }

  if (provider === 'ollama') {
    const ollamaRoot = cleanBase.replace(/\/v1$/i, '')
    add(`${ollamaRoot}/api/tags`)
    add(`${cleanBase}/models`)
    add(`${ollamaRoot}/v1/models`)
    return candidates
  }

  if (provider === 'anthropic') {
    if (cleanBase.toLowerCase().endsWith('/v1')) {
      add(`${cleanBase}/models`)
    } else {
      add(`${cleanBase}/v1/models`)
      add(`${cleanBase}/models`)
    }
    return candidates
  }

  add(`${cleanBase}/models`)
  if (!cleanBase.toLowerCase().endsWith('/v1')) {
    add(`${cleanBase}/v1/models`)
  }
  return candidates
}

export async function discoverProviderModelsCli(
  provider: string,
  opts?: DiscoverProviderModelsOptions,
): Promise<DiscoverProviderModelsResult> {
  const env = opts?.env ?? process.env
  const normalized =
    normalizeProviderName(provider) ?? provider.trim().toLowerCase()
  const settingsFields = readProviderSettingsFields()
  const settingsProvider = normalizeProviderName(settingsFields.provider)

  const resolvedBaseUrl =
    opts?.baseUrl?.trim() ||
    resolveProviderEndpoint(normalized, {
      activeProvider:
        normalizeProviderName(env.COPILOT_CLI_PROVIDER) ?? settingsProvider,
      activeBaseUrl:
        settingsProvider === normalized ? settingsFields.apiBaseUrl : undefined,
      env,
    })

  const apiKey = opts?.apiKey ?? resolveProviderApiKeyValue(normalized, env)
  const fetchImpl = opts?.fetchFn ?? fetchOverrideForTests ?? globalThis.fetch

  const headers: Record<string, string> = {
    Accept: 'application/json',
  }
  if (apiKey) {
    if (normalized === 'anthropic') {
      headers['x-api-key'] = apiKey
      headers['anthropic-version'] = '2023-06-01'
    } else if (normalized === 'gemini') {
      headers['x-goog-api-key'] = apiKey
    } else {
      headers.Authorization = `Bearer ${apiKey}`
    }
  }

  const candidateUrls = buildProbeCandidateUrls(normalized, resolvedBaseUrl)
  let lastEndpoint = candidateUrls[0] ?? `${resolvedBaseUrl}/models`
  let lastError: string | undefined

  for (const endpoint of candidateUrls) {
    lastEndpoint = endpoint
    const controller = new AbortController()
    const timeoutMs = opts?.timeoutMs ?? 5000
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    const onExternalAbort = () => controller.abort()
    opts?.signal?.addEventListener('abort', onExternalAbort, { once: true })

    try {
      const response = await fetchImpl(endpoint, {
        method: 'GET',
        headers,
        signal: controller.signal,
      })

      if (!response.ok) {
        lastError = `HTTP ${response.status} ${response.statusText}`.trim()
        continue
      }

      const payload: unknown = await response.json()
      const discovered = parseModelsResponsePayload(normalized, payload)
      return {
        provider: normalized,
        endpoint,
        models: discovered,
      }
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err)
    } finally {
      clearTimeout(timer)
      opts?.signal?.removeEventListener('abort', onExternalAbort)
    }
  }

  return {
    provider: normalized,
    endpoint: lastEndpoint,
    models: [],
    error: lastError ?? 'Failed to probe provider models endpoint',
  }
}

export function formatProviderStatusSummary(opts?: {
  activeProvider?: ProviderId
  activeBaseUrl?: string
  activeModel?: string | null
  env?: Record<string, string | undefined>
}): string {
  const env = opts?.env ?? process.env
  const activeProvider =
    opts?.activeProvider ??
    normalizeProviderName(env.COPILOT_CLI_PROVIDER) ??
    'anthropic'
  const activeBaseUrl =
    opts?.activeBaseUrl ??
    resolveProviderEndpoint(activeProvider, { activeProvider, env })

  const lines: string[] = [
    `Active provider: ${activeProvider} (${activeBaseUrl})${
      opts?.activeModel ? ` · Model: ${opts.activeModel}` : ''
    }`,
    'Supported LLM providers:',
  ]

  for (const def of PROVIDER_DEFINITIONS) {
    const isActive = def.id === activeProvider
    const marker = isActive ? '*' : ' '
    const activeBadge = isActive ? ' [active]' : ''
    const cred = getProviderCredentialStatus(def.id, env)
    const endpoint = resolveProviderEndpoint(def.id, {
      activeProvider,
      activeBaseUrl: isActive ? activeBaseUrl : undefined,
      env,
    })
    const credDetail = def.isKeylessLocal
      ? `${cred.badge} (keyless local)`
      : cred.configured
        ? `${cred.badge} (${cred.matchedEnvVar})`
        : `${cred.badge} (set ${def.apiKeyEnvVars[0]})`

    lines.push(
      `  ${marker} ${def.id}${activeBadge} — ${def.label} · ${credDetail} · ${endpoint} (default: ${def.defaultModel})`,
    )
  }

  return lines.join('\n')
}

export function syncProviderForSelectedModel(
  modelId: string,
  setAppState?: (updater: (prev: AppState) => AppState) => void,
): void {
  const trimmed = modelId.trim()
  if (!trimmed) return
  const hasExplicitPrefix = /^[a-z0-9_-]+:/i.test(trimmed)
  const isBareClaude = !hasExplicitPrefix && /^claude-/i.test(trimmed)
  if (!hasExplicitPrefix && !isBareClaude) return

  const targetProvider = isBareClaude
    ? 'anthropic'
    : normalizeProviderName(inferProviderForModelOption(trimmed))
  if (!targetProvider) return

  const prevProvider = normalizeProviderName(process.env.COPILOT_CLI_PROVIDER)
  if (prevProvider === targetProvider) return

  process.env.COPILOT_CLI_PROVIDER = targetProvider
  setProviderOverride(targetProvider)

  if (prevProvider && prevProvider !== targetProvider) {
    delete process.env.COPILOT_CLI_API_BASE_URL
    setApiBaseUrlOverride(undefined)
    updateSettingsForSource('userSettings', {
      provider: targetProvider,
      apiBaseUrl: undefined,
    } as unknown as SettingsJson)
  } else {
    updateSettingsForSource('userSettings', {
      provider: targetProvider,
    } as unknown as SettingsJson)
  }

  if (setAppState) {
    applySettingsChange('userSettings', setAppState)
  }
}

export function applyProviderSwitch(
  targetProvider: ProviderId,
  explicitBaseUrl: string | undefined,
  context: LocalJsxCommandContext,
): {
  provider: ProviderId
  endpoint: string
  model: string
  switchedModel: boolean
} {
  const def = getProviderDefinition(targetProvider)!
  const runtime = getCommandRuntime(context)
  const prevState = runtime.getAppState?.()
  const prevModel =
    prevState?.mainLoopModelForSession ?? prevState?.mainLoopModel ?? null

  process.env.COPILOT_CLI_PROVIDER = targetProvider
  setProviderOverride(targetProvider)
  if (explicitBaseUrl) {
    process.env.COPILOT_CLI_API_BASE_URL = explicitBaseUrl
    setApiBaseUrlOverride(explicitBaseUrl)
  } else {
    delete process.env.COPILOT_CLI_API_BASE_URL
    setApiBaseUrlOverride(undefined)
  }

  const settingsPatch = {
    provider: targetProvider,
    ...(explicitBaseUrl
      ? { apiBaseUrl: explicitBaseUrl }
      : { apiBaseUrl: undefined }),
  } as unknown as SettingsJson

  updateSettingsForSource('userSettings', settingsPatch)
  if (runtime.setAppState) {
    applySettingsChange('userSettings', runtime.setAppState)
  }

  const prevFamily = inferCurrentModelFamily(prevModel)
  const shouldSwitchModel = prevFamily !== targetProvider || !prevModel
  const nextModel = shouldSwitchModel
    ? def.defaultModel
    : (prevModel ?? def.defaultModel)

  if (shouldSwitchModel) {
    runtime.setAppState?.(prev => ({
      ...prev,
      mainLoopModelForSession: nextModel,
    }))
  }

  const endpoint = resolveProviderEndpoint(targetProvider, {
    activeProvider: targetProvider,
    activeBaseUrl: explicitBaseUrl,
  })

  return {
    provider: targetProvider,
    endpoint,
    model: nextModel,
    switchedModel: shouldSwitchModel,
  }
}

function formatByteSize(bytes?: number): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) {
    return ''
  }
  const gb = bytes / (1024 * 1024 * 1024)
  if (gb >= 1) return ` (${gb.toFixed(1)} GB)`
  const mb = bytes / (1024 * 1024)
  return ` (${mb.toFixed(0)} MB)`
}

export const providerCommand: Command = makeLocalJsxCommand({
  name: 'provider',
  aliases: ['providers'],
  description:
    'Switch active LLM provider, inspect provider credential status, or discover available models',
  argumentHint: '[status | list | models [provider] | <provider> [base-url]]',
  call: async (onDone, context, args) => {
    const trimmed = args.trim()
    const current = resolveActiveProviderState(context)

    if (!trimmed) {
      return React.createElement(ProviderPicker, {
        currentProvider: current.activeProvider,
        currentBaseUrl: current.customBaseUrl,
        onSelect: selection => {
          const normalized = normalizeProviderName(selection.provider)
          if (!normalized) {
            onDone(`Unknown provider "${selection.provider}".`)
            return
          }
          const def = getProviderDefinition(normalized)
          const customBaseUrl =
            selection.baseUrl && selection.baseUrl !== def?.defaultBaseUrl
              ? selection.baseUrl
              : undefined
          const applied = applyProviderSwitch(
            normalized,
            customBaseUrl,
            context,
          )
          onDone(
            `Switched active provider to ${applied.provider} (${applied.endpoint}) · Active model: ${applied.model}.`,
          )
        },
        onCancel: () => onDone(),
      })
    }

    const tokens = trimmed.split(/\s+/).filter(Boolean)
    const sub = (tokens[0] ?? '').toLowerCase()

    if (sub === 'status' || sub === 'list') {
      const summary = formatProviderStatusSummary({
        activeProvider: current.activeProvider,
        activeBaseUrl: current.activeBaseUrl,
        activeModel: current.activeModel,
      })
      onDone(summary)
      return null
    }

    if (sub === 'models') {
      const rawTarget = tokens[1]
      const explicitUrl = tokens[2]
      const targetProvider = rawTarget
        ? normalizeProviderName(rawTarget)
        : current.activeProvider

      if (!targetProvider) {
        onDone(
          `Unknown provider "${rawTarget}". Supported providers: ${PROVIDER_DEFINITIONS.map(p => p.id).join(', ')}.`,
        )
        return null
      }

      const discovery = await discoverProviderModelsCli(targetProvider, {
        baseUrl:
          explicitUrl ??
          (targetProvider === current.activeProvider
            ? current.customBaseUrl
            : undefined),
        signal: context.abortController?.signal,
      })

      if (discovery.error) {
        onDone(
          `Failed to discover models for ${discovery.provider} at ${discovery.endpoint}: ${discovery.error}`,
        )
        return null
      }

      if (discovery.models.length === 0) {
        onDone(
          `No models returned by ${discovery.provider} (${discovery.endpoint}).`,
        )
        return null
      }

      const lines = discovery.models.map(
        m =>
          `  • ${m.qualifiedId}${
            m.ownedBy ? ` (${m.ownedBy})` : ''
          }${formatByteSize(m.sizeBytes)}`,
      )
      onDone(
        `Discovered ${discovery.models.length} model(s) from ${discovery.provider} (${discovery.endpoint}):\n${lines.join('\n')}`,
      )
      return null
    }

    const targetProvider = normalizeProviderName(sub)
    if (!targetProvider) {
      onDone(
        `Unknown provider or subcommand "${tokens[0]}". Supported providers: ${PROVIDER_DEFINITIONS.map(p => p.id).join(', ')}. Subcommands: status, list, models [provider].`,
      )
      return null
    }

    const explicitBaseUrl = tokens[1]?.trim()
    if (explicitBaseUrl && !/^https?:\/\/\S+$/i.test(explicitBaseUrl)) {
      onDone(
        `Invalid base URL "${explicitBaseUrl}". Expected an http:// or https:// URL (e.g. /provider ${targetProvider} https://api.example.com/v1).`,
      )
      return null
    }

    const applied = applyProviderSwitch(
      targetProvider,
      explicitBaseUrl,
      context,
    )
    onDone(
      `Switched active provider to ${applied.provider} (${applied.endpoint}) · Active model: ${applied.model}.`,
    )
    return null
  },
})
