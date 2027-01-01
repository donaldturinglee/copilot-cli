import React from 'react'
import { Select } from '../custom_select/select.js'
import { Box } from '../../ink/components/box.js'
import { ThemedText } from '../design_system/themed_text.js'

export interface ModelSelectorProps {
  selectedModel?: string
  onSelect: (model: string | undefined) => void
  onCancel?: () => void
}

const AGENT_MODEL_OPTIONS = [
  {
    label: 'Inherit from parent (recommended)',
    value: 'inherit',
    description: 'Uses the active conversation model and shares prompt cache',
  },
  {
    label: 'Sonnet (default balanced tier)',
    value: 'sonnet',
    description: 'Balanced speed and coding capability across active provider',
  },
  {
    label: 'Opus (deep reasoning tier)',
    value: 'opus',
    description: 'Deepest reasoning for complex architecture and planning',
  },
  {
    label: 'Haiku (fast tier)',
    value: 'haiku',
    description: 'Fast, lightweight model for quick exploration tasks',
  },
  {
    label: 'OpenAI GPT-4.1 (openai:gpt-4.1)',
    value: 'openai:gpt-4.1',
    description: 'Explicit OpenAI flagship coding model',
  },
  {
    label: 'Google Gemini 2.5 Pro (gemini:gemini-2.5-pro)',
    value: 'gemini:gemini-2.5-pro',
    description: 'Explicit Google Gemini long-context reasoning model',
  },
  {
    label: 'Local Ollama Qwen 2.5 Coder (ollama:qwen2.5-coder:7b)',
    value: 'ollama:qwen2.5-coder:7b',
    description: 'Explicit local keyless Ollama coding model',
  },
]

/**
 * Model tier selector for custom subagent definitions.
 */
export function ModelSelector({
  selectedModel,
  onSelect,
  onCancel,
}: ModelSelectorProps): React.ReactNode {
  return (
    <Box flexDirection="column" gap={1}>
      <ThemedText bold>Select subagent model</ThemedText>
      <Select
        options={AGENT_MODEL_OPTIONS}
        defaultValue={selectedModel ?? 'inherit'}
        onChange={val => onSelect(val === 'inherit' ? undefined : val)}
        onCancel={onCancel}
      />
    </Box>
  )
}
