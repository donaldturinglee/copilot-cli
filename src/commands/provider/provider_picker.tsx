import React, { useMemo } from 'react'
import { Select } from '../../components/custom_select/select.js'
import { Dialog } from '../../components/design_system/dialog.js'
import { ThemedText } from '../../components/design_system/themed_text.js'
import { Box } from '../../ink/components/box.js'

export type ProviderId =
  | 'anthropic'
  | 'openai'
  | 'gemini'
  | 'openrouter'
  | 'ollama'
  | 'lmstudio'
  | 'vllm'
  | 'local'

export type ProviderCredentialBadge =
  | '[API Key Set]'
  | '[Local / Keyless]'
  | '[Missing Key]'

export type ProviderDefinition = {
  readonly id: ProviderId
  readonly label: string
  readonly defaultModel: string
  readonly defaultBaseUrl: string
  readonly apiKeyEnvVars: readonly string[]
  readonly baseUrlEnvVars: readonly string[]
  readonly isKeylessLocal: boolean
}

export const PROVIDER_DEFINITIONS: readonly ProviderDefinition[] = [
  {
    id: 'anthropic',
    label: 'Anthropic (Claude)',
    defaultModel: 'claude-sonnet-4-6',
    defaultBaseUrl: 'https://api.anthropic.com',
    apiKeyEnvVars: ['ANTHROPIC_API_KEY'],
    baseUrlEnvVars: ['ANTHROPIC_BASE_URL'],
    isKeylessLocal: false,
  },
  {
    id: 'openai',
    label: 'OpenAI',
    defaultModel: 'openai:gpt-4.1',
    defaultBaseUrl: 'https://api.openai.com/v1',
    apiKeyEnvVars: ['OPENAI_API_KEY'],
    baseUrlEnvVars: ['OPENAI_BASE_URL'],
    isKeylessLocal: false,
  },
  {
    id: 'gemini',
    label: 'Google Gemini',
    defaultModel: 'gemini:gemini-2.5-pro',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    apiKeyEnvVars: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
    baseUrlEnvVars: ['GEMINI_BASE_URL'],
    isKeylessLocal: false,
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    defaultModel: 'openrouter:anthropic/claude-sonnet-4',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    apiKeyEnvVars: ['OPENROUTER_API_KEY'],
    baseUrlEnvVars: ['OPENROUTER_BASE_URL'],
    isKeylessLocal: false,
  },
  {
    id: 'ollama',
    label: 'Ollama (Local)',
    defaultModel: 'ollama:qwen2.5-coder:7b',
    defaultBaseUrl: 'http://localhost:11434/v1',
    apiKeyEnvVars: ['OLLAMA_API_KEY'],
    baseUrlEnvVars: ['OLLAMA_BASE_URL', 'OLLAMA_HOST'],
    isKeylessLocal: true,
  },
  {
    id: 'lmstudio',
    label: 'LM Studio (Local)',
    defaultModel: 'lmstudio:local-model',
    defaultBaseUrl: 'http://localhost:1234/v1',
    apiKeyEnvVars: ['LMSTUDIO_API_KEY'],
    baseUrlEnvVars: ['LMSTUDIO_BASE_URL'],
    isKeylessLocal: true,
  },
  {
    id: 'vllm',
    label: 'vLLM (Local / Self-Hosted)',
    defaultModel: 'vllm:local-model',
    defaultBaseUrl: 'http://localhost:8000/v1',
    apiKeyEnvVars: ['VLLM_API_KEY'],
    baseUrlEnvVars: ['VLLM_BASE_URL'],
    isKeylessLocal: true,
  },
  {
    id: 'local',
    label: 'Local OpenAI-Compatible',
    defaultModel: 'local:local-model',
    defaultBaseUrl: 'http://localhost:8080/v1',
    apiKeyEnvVars: ['LOCAL_LLM_API_KEY', 'COPILOT_CLI_API_KEY'],
    baseUrlEnvVars: ['LOCAL_LLM_BASE_URL'],
    isKeylessLocal: true,
  },
] as const

export function normalizeProviderName(
  raw?: string | null,
): ProviderId | null {
  if (!raw) return null
  const lower = raw.trim().toLowerCase()
  if (!lower) return null
  if (lower === 'claude') return 'anthropic'
  if (lower === 'google') return 'gemini'
  const match = PROVIDER_DEFINITIONS.find(p => p.id === lower)
  return match ? match.id : null
}

export function getProviderDefinition(
  provider: string,
): ProviderDefinition | undefined {
  const normalized = normalizeProviderName(provider)
  if (!normalized) return undefined
  return PROVIDER_DEFINITIONS.find(p => p.id === normalized)
}

export function getProviderCredentialStatus(
  provider: string,
  env: Record<string, string | undefined> = process.env,
): {
  badge: ProviderCredentialBadge
  configured: boolean
  matchedEnvVar?: string
  expectedEnvVar?: string
} {
  const def = getProviderDefinition(provider)
  if (!def) {
    return {
      badge: '[Missing Key]',
      configured: false,
    }
  }

  for (const key of def.apiKeyEnvVars) {
    const val = env[key]
    if (typeof val === 'string' && val.trim().length > 0) {
      return {
        badge: def.isKeylessLocal ? '[Local / Keyless]' : '[API Key Set]',
        configured: true,
        matchedEnvVar: key,
        expectedEnvVar: def.apiKeyEnvVars[0],
      }
    }
  }

  if (def.isKeylessLocal) {
    return {
      badge: '[Local / Keyless]',
      configured: true,
      expectedEnvVar: def.apiKeyEnvVars[0],
    }
  }

  return {
    badge: '[Missing Key]',
    configured: false,
    expectedEnvVar: def.apiKeyEnvVars[0],
  }
}

export function resolveProviderEndpoint(
  provider: string,
  opts?: {
    activeProvider?: string | null
    activeBaseUrl?: string | null
    env?: Record<string, string | undefined>
  },
): string {
  const def = getProviderDefinition(provider)
  const env = opts?.env ?? process.env
  const normalizedTarget = def?.id ?? provider.trim().toLowerCase()
  const normalizedActive = normalizeProviderName(opts?.activeProvider)

  if (
    opts?.activeBaseUrl &&
    opts.activeBaseUrl.trim().length > 0 &&
    (!normalizedActive || normalizedActive === normalizedTarget)
  ) {
    return opts.activeBaseUrl.trim()
  }

  const cliEnvProvider = normalizeProviderName(env.COPILOT_CLI_PROVIDER)
  const cliEnvBaseUrl = env.COPILOT_CLI_API_BASE_URL?.trim()
  if (
    cliEnvBaseUrl &&
    ((cliEnvProvider && cliEnvProvider === normalizedTarget) ||
      (!cliEnvProvider && normalizedActive === normalizedTarget))
  ) {
    return cliEnvBaseUrl
  }

  if (def) {
    for (const envKey of def.baseUrlEnvVars) {
      const candidate = env[envKey]?.trim()
      if (candidate) {
        if (envKey === 'OLLAMA_HOST' && !/^https?:\/\//i.test(candidate)) {
          return `http://${candidate}`
        }
        return candidate
      }
    }
    return def.defaultBaseUrl
  }

  return cliEnvBaseUrl ?? 'http://localhost:8080/v1'
}

export type ProviderSelection = {
  provider: string
  defaultModel: string
  baseUrl?: string
}

export type ProviderPickerProps = {
  currentProvider?: string | null
  currentBaseUrl?: string | null
  env?: Record<string, string | undefined>
  onSelect: (selection: ProviderSelection) => void
  onCancel: () => void
}

export function ProviderPicker({
  currentProvider,
  currentBaseUrl,
  env = process.env,
  onSelect,
  onCancel,
}: ProviderPickerProps): React.ReactNode {
  const resolvedCurrent = useMemo<ProviderId>(
    () => normalizeProviderName(currentProvider) ?? 'anthropic',
    [currentProvider],
  )

  const entries = useMemo(
    () =>
      PROVIDER_DEFINITIONS.map(def => {
        const cred = getProviderCredentialStatus(def.id, env)
        const endpoint = resolveProviderEndpoint(def.id, {
          activeProvider: resolvedCurrent,
          activeBaseUrl:
            resolvedCurrent === def.id ? currentBaseUrl : undefined,
          env,
        })
        return {
          def,
          cred,
          endpoint,
        }
      }),
    [currentBaseUrl, env, resolvedCurrent],
  )

  const selectOptions = useMemo(
    () =>
      entries.map(({ def, cred, endpoint }) => ({
        label: `${def.label} (${def.id}) ${cred.badge}`,
        value: def.id,
        description: `Endpoint: ${endpoint} · Default model: ${def.defaultModel}`,
      })),
    [entries],
  )

  const activeEndpoint =
    entries.find(e => e.def.id === resolvedCurrent)?.endpoint ??
    PROVIDER_DEFINITIONS[0]!.defaultBaseUrl

  return (
    <Dialog
      title="Select LLM Provider (/provider)"
      subtitle={`Active: ${resolvedCurrent} (${activeEndpoint})`}
      width={82}
      overlayId="provider-picker"
      onCancel={onCancel}
    >
      <Box flexDirection="column" gap={1}>
        <Select
          defaultValue={resolvedCurrent}
          visibleOptionCount={PROVIDER_DEFINITIONS.length}
          options={selectOptions}
          onChange={selectedId => {
            const match = entries.find(e => e.def.id === selectedId)
            if (!match) return
            onSelect({
              provider: match.def.id,
              defaultModel: match.def.defaultModel,
              baseUrl: match.endpoint,
            })
          }}
          onCancel={onCancel}
        />
        <ThemedText dimColor>
          Enter to switch provider &amp; default model · Esc to cancel
        </ThemedText>
      </Box>
    </Dialog>
  )
}
