import React from 'react'
import { FIGURES } from '../../constants/figures.js'
import { Box } from '../../ink/components/box.js'
import { ThemedText } from '../design_system/themed_text.js'

export type SelectOptionProps = {
  label: string
  index?: number
  hideIndex?: boolean
  description?: string
  isFocused: boolean
  isSelected: boolean
  disabled?: boolean
  multi?: boolean
}

export function SelectOption({
  label,
  index,
  hideIndex = false,
  description,
  isFocused,
  isSelected,
  disabled = false,
  multi = false,
}: SelectOptionProps): React.ReactNode {
  const prefix = isFocused ? FIGURES.pointer : ' '
  const check = multi
    ? isSelected
      ? FIGURES.checkboxOn
      : FIGURES.checkboxOff
    : isSelected
      ? FIGURES.tick
      : ''
  const showNumber = !multi && !hideIndex && typeof index === 'number'
  const descIndent = multi ? 4 : showNumber ? 5 : 2

  return (
    <Box flexDirection="column">
      <Box flexDirection="row" gap={1}>
        <ThemedText color={isFocused ? 'suggestion' : 'inactive'}>
          {prefix}
        </ThemedText>
        {showNumber ? (
          <ThemedText dimColor={!isFocused} color={isFocused ? 'suggestion' : undefined}>
            {index + 1}.
          </ThemedText>
        ) : null}
        {multi ? (
          <ThemedText color={isSelected ? 'success' : 'inactive'}>
            {check}
          </ThemedText>
        ) : null}
        <ThemedText
          color={
            disabled
              ? 'inactive'
              : isFocused
                ? 'suggestion'
                : isSelected
                  ? 'success'
                  : 'text'
          }
          bold={isFocused}
          dimColor={disabled}
        >
          {label}
        </ThemedText>
        {!multi && isSelected ? (
          <ThemedText color="success">{FIGURES.tick}</ThemedText>
        ) : null}
      </Box>
      {description ? (
        <Box paddingLeft={descIndent}>
          <ThemedText dimColor>{description}</ThemedText>
        </Box>
      ) : null}
    </Box>
  )
}
