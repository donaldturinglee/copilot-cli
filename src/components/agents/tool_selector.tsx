import React from 'react'
import { SelectMulti } from '../custom_select/select_multi.js'
import { Box } from '../../ink/components/box.js'
import { ThemedText } from '../design_system/themed_text.js'
import type { Tools } from '../../tool.js'

export interface ToolSelectorProps {
  tools: Tools
  selectedTools?: string[]
  onSubmit: (tools: string[] | undefined) => void
  onCancel?: () => void
}

/**
 * Multi-select tool allowlist picker for custom subagent definitions.
 */
export function ToolSelector({
  tools,
  selectedTools,
  onSubmit,
  onCancel,
}: ToolSelectorProps): React.ReactNode {
  const allToolNames = tools.map(t => t.name)
  const options = allToolNames.map(name => ({
    label: name,
    value: name,
  }))
  const defaultValues =
    selectedTools === undefined ||
    (selectedTools.length === 1 && selectedTools[0] === '*')
      ? allToolNames
      : selectedTools

  return (
    <Box flexDirection="column" gap={1}>
      <ThemedText bold>Select allowed tools for this agent</ThemedText>
      <SelectMulti
        options={options}
        defaultValues={defaultValues}
        onSubmit={chosen => {
          if (chosen.length === allToolNames.length) {
            onSubmit(undefined)
          } else {
            onSubmit(chosen)
          }
        }}
        onCancel={onCancel}
      />
    </Box>
  )
}
