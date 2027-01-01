import React from 'react'
import { Box } from '../ink/components/box.js'
import type { EffortLevel, EffortValue } from '../types/forward.js'
import {
  getDisplayedEffortLevel,
  getEffortLevelDescription,
} from '../utilities/effort.js'
import { Select } from './custom_select/select.js'
import { Dialog } from './design_system/dialog.js'
import { ThemedText } from './design_system/themed_text.js'

export type EffortChoice = EffortLevel | 'auto'

export type EffortPickerProps = {
  currentEffort?: EffortValue
  model: string
  onSelect: (choice: EffortChoice) => void
  onCancel: () => void
}

export function EffortPicker({
  currentEffort,
  model,
  onSelect,
  onCancel,
}: EffortPickerProps): React.ReactNode {
  const effectiveDefault = getDisplayedEffortLevel(model, undefined) ?? 'medium'
  const activeLabel =
    currentEffort === undefined
      ? `auto (currently ${effectiveDefault})`
      : String(currentEffort)

  const defaultChoice: EffortChoice =
    typeof currentEffort === 'string' ? currentEffort : 'auto'

  return (
    <Dialog
      title="Reasoning Effort (/effort)"
      subtitle={`Current: ${activeLabel} · Model: ${model}`}
      overlayId="effort-picker"
      onCancel={onCancel}
    >
      <Box flexDirection="column" gap={1}>
        <Select<EffortChoice>
          defaultValue={defaultChoice}
          options={[
            {
              label: `Auto (model default: ${effectiveDefault})`,
              value: 'auto',
              description: 'Automatically select optimal reasoning depth for active model',
            },
            {
              label: 'Low',
              value: 'low',
              description: getEffortLevelDescription('low'),
            },
            {
              label: 'Medium',
              value: 'medium',
              description: getEffortLevelDescription('medium'),
            },
            {
              label: 'High',
              value: 'high',
              description: getEffortLevelDescription('high'),
            },
            {
              label: 'Max',
              value: 'max',
              description: 'Maximum reasoning depth for complex architecture & debugging',
            },
          ]}
          onChange={onSelect}
          onCancel={onCancel}
        />
      </Box>
    </Dialog>
  )
}
