import React from 'react'
import { FIGURES } from '../../constants/figures.js'
import { Box } from '../../ink/components/box.js'
import { ThemedText } from '../design_system/themed_text.js'
import type { SelectOptionItem } from './option_map.js'
import { SelectInputOption } from './select_input_option.js'
import { SelectOption } from './select_option.js'
import { useSelectNavigation } from './use_select_navigation.js'
import { useSelectState } from './use_select_state.js'

export type SelectProps<T extends string = string> = {
  options: readonly SelectOptionItem<T>[]
  defaultValue?: T
  visibleOptionCount?: number
  hideIndexes?: boolean
  isDisabled?: boolean
  onChange?: (value: T) => void
  onFocus?: (value: T) => void
  onCancel?: () => void
}

export function Select<T extends string = string>({
  options,
  defaultValue,
  visibleOptionCount = 8,
  hideIndexes = false,
  isDisabled = false,
  onChange,
  onFocus,
  onCancel,
}: SelectProps<T>): React.ReactNode {
  const state = useSelectState({
    options,
    defaultValue,
    visibleOptionCount,
    onChange,
    onFocus,
  })

  const focusedOption = options.find(o => o.value === state.focusedValue)

  useSelectNavigation({
    onNext: state.focusNextOption,
    onPrevious: state.focusPreviousOption,
    onAccept: state.selectFocusedOption,
    onNumberSelect: hideIndexes ? undefined : state.selectOptionAtIndex,
    onCancel,
    isDisabled,
    isInputFocused: focusedOption?.type === 'input',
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
      {state.visibleOptions.map((opt, idx) => {
        const optionIndex = state.visibleFromIndex + idx
        const isFocused = !isDisabled && state.focusedValue === opt.value
        if (opt.type === 'input') {
          return (
            <SelectInputOption
              key={opt.value}
              index={optionIndex}
              hideIndex={hideIndexes}
              placeholder={opt.placeholder ?? opt.label}
              value={opt.inputValue ?? ''}
              onChange={val => opt.onInputChange?.(val)}
              onSubmit={val => {
                if (opt.onInputSubmit) {
                  opt.onInputSubmit(val)
                } else {
                  state.selectFocusedOption()
                }
              }}
              isFocused={isFocused}
            />
          )
        }
        return (
          <SelectOption
            key={opt.value}
            index={optionIndex}
            hideIndex={hideIndexes}
            label={opt.label}
            description={opt.description}
            isFocused={isFocused}
            isSelected={state.selectedValue === opt.value}
            disabled={opt.disabled}
          />
        )
      })}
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
