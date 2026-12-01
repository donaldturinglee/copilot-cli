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
    label: 'Sonnet',
    value: 'sonnet',
    description: 'Balanced speed and coding capability',
  },
  {
    label: 'Opus',
    value: 'opus',
    description: 'Deepest reasoning for complex architecture and planning',
  },
  {
    label: 'Haiku',
    value: 'haiku',
    description: 'Fast, lightweight model for quick exploration tasks',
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
