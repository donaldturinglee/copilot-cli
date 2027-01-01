import React from 'react'
import { FIGURES } from '../../constants/figures.js'
import { Box } from '../../ink/components/box.js'
import { ThemedText } from '../design_system/themed_text.js'
import type { SelectOptionItem } from './option_map.js'
import { SelectOption } from './select_option.js'
import { useMultiSelectState } from './use_multi_select_state.js'
import { useSelectNavigation } from './use_select_navigation.js'

export type SelectMultiProps<T extends string = string> = {
  options: readonly SelectOptionItem<T>[]
  defaultValues?: readonly T[]
  visibleOptionCount?: number
  isDisabled?: boolean
  onChange?: (values: T[]) => void
  onSubmit?: (values: T[]) => void
  onCancel?: () => void
}

export function SelectMulti<T extends string = string>({
  options,
  defaultValues = [],
  visibleOptionCount = 8,
  isDisabled = false,
  onChange,
  onSubmit,
  onCancel,
}: SelectMultiProps<T>): React.ReactNode {
  const state = useMultiSelectState({
    options,
    defaultValues,
    visibleOptionCount,
    onChange,
    onSubmit,
  })

  useSelectNavigation({
    onNext: state.focusNextOption,
    onPrevious: state.focusPreviousOption,
    onToggle: state.toggleFocusedOption,
    onAccept: state.submit,
    onCancel,
    isDisabled,
  })

  const hiddenAbove = state.visibleFromIndex
  const hiddenBelow = Math.max(0, options.length - state.visibleToIndex)

  return (
    <Box flexDirection="column">
      {hiddenAbove > 0 ? (
        <Box paddingLeft={2}>
          <ThemedText dimColor>
            {FIGURES.arrowUp} {hiddenAbove} more above
          </ThemedText>
        </Box>
      ) : null}
      {state.visibleOptions.map(opt => (
        <SelectOption
          key={opt.value}
          label={opt.label}
          description={opt.description}
          isFocused={!isDisabled && state.focusedValue === opt.value}
          isSelected={state.selectedValues.includes(opt.value)}
          disabled={opt.disabled}
          multi={true}
        />
      ))}
      {hiddenBelow > 0 ? (
        <Box paddingLeft={2}>
          <ThemedText dimColor>
            {FIGURES.arrowDown} {hiddenBelow} more below
          </ThemedText>
        </Box>
      ) : null}
    </Box>
  )
}
