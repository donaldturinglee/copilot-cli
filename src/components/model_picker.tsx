import React, { useMemo } from 'react'
import { Box } from '../ink/components/box.js'
import { Select } from './custom_select/select.js'
import { Dialog } from './design_system/dialog.js'
import { ThemedText } from './design_system/themed_text.js'

export const AVAILABLE_MODELS = [
  // Anthropic
  {
    id: 'claude-sonnet-4-6',
    label: '[Anthropic] Claude Sonnet 4.6 (Default)',
    description: 'Balanced speed, intelligence, and coding quality',
    provider: 'anthropic',
  },
  {
    id: 'claude-opus-4-6',
    label: '[Anthropic] Claude Opus 4.6',
    description: 'Maximum reasoning depth for complex engineering tasks',
    provider: 'anthropic',
  },
  {
    id: 'claude-haiku-4-5',
    label: '[Anthropic] Claude Haiku 4.5',
    description: 'Fastest low-latency responses',
    provider: 'anthropic',
  },
  // OpenAI
  {
    id: 'openai:gpt-4.1',
    label: '[OpenAI] GPT-4.1 (openai:gpt-4.1)',
    description: 'Flagship OpenAI coding and long-context instruction model',
    provider: 'openai',
  },
  {
    id: 'openai:gpt-4.1-mini',
    label: '[OpenAI] GPT-4.1 Mini (openai:gpt-4.1-mini)',
    description: 'Fast, cost-efficient OpenAI coding and tool-use model',
    provider: 'openai',
  },
  {
    id: 'openai:o3',
    label: '[OpenAI] o3 (openai:o3)',
    description: 'Frontier reasoning model for architecture and deep debugging',
    provider: 'openai',
  },
  {
    id: 'openai:o4-mini',
    label: '[OpenAI] o4-mini (openai:o4-mini)',
    description: 'High-speed reasoning model optimized for code and analysis',
    provider: 'openai',
  },
  {
    id: 'openai:gpt-4o',
    label: '[OpenAI] GPT-4o (openai:gpt-4o)',
    description: 'Multimodal general-purpose OpenAI model',
    provider: 'openai',
  },
  // Google Gemini
  {
    id: 'gemini:gemini-2.5-pro',
    label: '[Google Gemini] Gemini 2.5 Pro (gemini:gemini-2.5-pro)',
    description: 'Deep reasoning and 1M+ token context window',
    provider: 'gemini',
  },
  {
    id: 'gemini:gemini-2.5-flash',
    label: '[Google Gemini] Gemini 2.5 Flash (gemini:gemini-2.5-flash)',
    description: 'Fast multimodal workhorse with hybrid thinking',
    provider: 'gemini',
  },
  {
    id: 'gemini:gemini-2.0-flash',
    label: '[Google Gemini] Gemini 2.0 Flash (gemini:gemini-2.0-flash)',
    description: 'Low-latency high-throughput Gemini model',
    provider: 'gemini',
  },
  // Local (Ollama / LM Studio / vLLM)
  {
    id: 'ollama:qwen2.5-coder:7b',
    label: '[Local · Ollama] Qwen 2.5 Coder 7B (ollama:qwen2.5-coder:7b)',
    description: 'Local Ollama coding model (http://localhost:11434)',
    provider: 'ollama',
  },
  {
    id: 'ollama:llama3.3',
    label: '[Local · Ollama] Llama 3.3 (ollama:llama3.3)',
    description: 'Local Ollama general reasoning model (http://localhost:11434)',
    provider: 'ollama',
  },
  {
    id: 'lmstudio:local-model',
    label: '[Local · LM Studio] Local Model (lmstudio:local-model)',
    description: 'Active model served by LM Studio (http://localhost:1234/v1)',
    provider: 'lmstudio',
  },
  {
    id: 'vllm:local-model',
    label: '[Local · vLLM] Local Model (vllm:local-model)',
    description: 'OpenAI-compatible vLLM model server (http://localhost:8000/v1)',
    provider: 'vllm',
  },
] as const

export type AvailableModelEntry = (typeof AVAILABLE_MODELS)[number]

export type ExtraModelOption = {
  id: string
  label: string
  description?: string
}

export type ModelPickerProps = {
  currentModel?: string | null
  extraModels?: ReadonlyArray<ExtraModelOption>
  filterProvider?: string
  visibleOptionCount?: number
  onSelect: (modelId: string) => void
  onCancel: () => void
}

const KNOWN_PROVIDER_PREFIXES = new Set([
  'anthropic',
  'openai',
  'gemini',
  'google',
  'openrouter',
  'ollama',
  'lmstudio',
  'vllm',
  'local',
])

const LOCAL_PROVIDER_IDS = new Set(['ollama', 'lmstudio', 'vllm', 'local'])

export function inferProviderForModelOption(
  modelId: string,
  explicitProvider?: string,
): string {
  if (explicitProvider) {
    const lower = explicitProvider.trim().toLowerCase()
    if (lower === 'google') return 'gemini'
    if (lower === 'claude') return 'anthropic'
    return lower
  }
  const trimmed = modelId.trim()
  const colonIdx = trimmed.indexOf(':')
  if (colonIdx > 0) {
    const prefix = trimmed.slice(0, colonIdx).toLowerCase()
    if (KNOWN_PROVIDER_PREFIXES.has(prefix)) {
      return prefix === 'google' ? 'gemini' : prefix
    }
  }
  const lowerId = trimmed.toLowerCase()
  if (
    lowerId.startsWith('claude') ||
    lowerId.startsWith('sonnet') ||
    lowerId.startsWith('opus') ||
    lowerId.startsWith('haiku')
  ) {
    return 'anthropic'
  }
  if (
    lowerId.startsWith('gpt-') ||
    lowerId.startsWith('o1') ||
    lowerId.startsWith('o3') ||
    lowerId.startsWith('o4') ||
    lowerId.startsWith('chatgpt-')
  ) {
    return 'openai'
  }
  if (lowerId.startsWith('gemini-')) {
    return 'gemini'
  }
  return ''
}

function matchesProviderFilter(
  modelProvider: string,
  rawFilter?: string,
): boolean {
  if (!rawFilter || !rawFilter.trim()) {
    return true
  }
  const normalizedFilter = rawFilter.trim().toLowerCase()
  const target =
    normalizedFilter === 'google'
      ? 'gemini'
      : normalizedFilter === 'claude'
        ? 'anthropic'
        : normalizedFilter

  if (!modelProvider) {
    // Unprefixed extraModels passed alongside a filter are kept visible
    return true
  }

  if (target === 'local') {
    return LOCAL_PROVIDER_IDS.has(modelProvider)
  }

  return modelProvider === target
}

export function ModelPicker({
  currentModel,
  extraModels,
  filterProvider,
  visibleOptionCount = 10,
  onSelect,
  onCancel,
}: ModelPickerProps): React.ReactNode {
  const options = useMemo(() => {
    const merged: Array<{
      id: string
      label: string
      description?: string
      provider: string
    }> = AVAILABLE_MODELS.map(m => ({
      id: m.id,
      label: m.label,
      description: m.description,
      provider: m.provider,
    }))

    const seenIds = new Set<string>(merged.map(m => m.id))

    if (extraModels) {
      for (const extra of extraModels) {
        if (!extra.id || seenIds.has(extra.id)) continue
        seenIds.add(extra.id)
        merged.push({
          id: extra.id,
          label: extra.label,
          description: extra.description,
          provider: inferProviderForModelOption(extra.id),
        })
      }
    }

    return merged
      .filter(m => matchesProviderFilter(m.provider, filterProvider))
      .map(m => ({
        label: m.label,
        value: m.id,
        description: m.description,
      }))
  }, [extraModels, filterProvider])

  const defaultSelected = useMemo(() => {
    if (currentModel && options.some(o => o.value === currentModel)) {
      return currentModel
    }
    return options[0]?.value ?? AVAILABLE_MODELS[0].id
  }, [currentModel, options])

  const subtitle = filterProvider
    ? `Current: ${currentModel ?? 'default (claude-sonnet-4-6)'} · Provider: ${filterProvider}`
    : `Current: ${currentModel ?? 'default (claude-sonnet-4-6)'}`

  return (
    <Dialog
      title="Select Model (/model)"
      subtitle={subtitle}
      width={78}
      overlayId="model-picker"
      onCancel={onCancel}
    >
      <Box flexDirection="column" gap={1}>
        <ThemedText dimColor>
          Vendors: Anthropic · OpenAI · Google Gemini · Local (Ollama / LM Studio / vLLM)
        </ThemedText>
        {options.length > 0 ? (
          <Select
            key={filterProvider ?? 'all'}
            defaultValue={defaultSelected}
            visibleOptionCount={visibleOptionCount}
            options={options}
            onChange={onSelect}
            onCancel={onCancel}
          />
        ) : (
          <ThemedText dimColor>
            No models match provider filter &quot;{filterProvider}&quot;.
          </ThemedText>
        )}
        <ThemedText dimColor>Enter to apply · Esc to cancel</ThemedText>
      </Box>
    </Dialog>
  )
}
