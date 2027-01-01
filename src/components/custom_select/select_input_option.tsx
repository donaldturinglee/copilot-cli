import React from 'react'
import { FIGURES } from '../../constants/figures.js'
import { Box } from '../../ink/components/box.js'
import { ThemedText } from '../design_system/themed_text.js'
import { useSelectInput } from './use_select_input.js'

export type SelectInputOptionProps = {
  index?: number
  hideIndex?: boolean
  placeholder?: string
  value: string
  onChange: (value: string) => void
  onSubmit?: (value: string) => void
  isFocused: boolean
}

export function SelectInputOption({
  index,
  hideIndex = false,
  placeholder = 'Type custom value…',
  value,
  onChange,
  onSubmit,
  isFocused,
}: SelectInputOptionProps): React.ReactNode {
  const { cursorOffset } = useSelectInput({
    value,
    onChange,
    onSubmit,
    isActive: isFocused,
  })
  const showNumber = !hideIndex && typeof index === 'number'

  return (
    <Box flexDirection="row" gap={1}>
      <ThemedText color={isFocused ? 'suggestion' : 'inactive'}>
        {isFocused ? FIGURES.pointer : ' '}
      </ThemedText>
      {showNumber ? (
        <ThemedText
          dimColor={!isFocused}
          color={isFocused ? 'suggestion' : undefined}
        >
          {index + 1}.
        </ThemedText>
      ) : null}
      {value.length > 0 ? (
        isFocused ? (
          <ThemedText color="suggestion">
            {value.slice(0, cursorOffset)}
            <ThemedText inverse>
              {cursorOffset < value.length ? value[cursorOffset] : ' '}
            </ThemedText>
            {cursorOffset < value.length
              ? value.slice(cursorOffset + 1)
              : null}
          </ThemedText>
        ) : (
          <ThemedText color="text">{value}</ThemedText>
        )
      ) : isFocused ? (
        <ThemedText dimColor>
          <ThemedText inverse>{placeholder[0] ?? ' '}</ThemedText>
          {placeholder.slice(1)}
        </ThemedText>
      ) : (
        <ThemedText dimColor>{placeholder}</ThemedText>
      )}
    </Box>
  )
}
