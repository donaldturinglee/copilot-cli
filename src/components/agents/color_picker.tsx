import React from 'react'
import { Select } from '../custom_select/select.js'
import { Box } from '../../ink/components/box.js'
import { ThemedText } from '../design_system/themed_text.js'
import {
  AGENT_COLORS,
  type AgentColorName,
} from '../../tools/agent_tool/agent_color_manager.js'

export interface ColorPickerProps {
  selectedColor?: AgentColorName
  onSelect: (color: AgentColorName | undefined) => void
  onCancel?: () => void
}

/**
 * Interactive subagent badge color selector.
 */
export function ColorPicker({
  selectedColor,
  onSelect,
  onCancel,
}: ColorPickerProps): React.ReactNode {
  const options = [
    { label: 'Automatic (default)', value: '__auto__' },
    ...AGENT_COLORS.map(color => ({
      label: color.charAt(0).toUpperCase() + color.slice(1),
      value: color,
    })),
  ]

  return (
    <Box flexDirection="column" gap={1}>
      <ThemedText bold>Select agent accent color</ThemedText>
      <Select
        options={options}
        defaultValue={selectedColor ?? '__auto__'}
        onChange={val =>
          onSelect(val === '__auto__' ? undefined : (val as AgentColorName))
        }
        onCancel={onCancel}
      />
    </Box>
  )
}
