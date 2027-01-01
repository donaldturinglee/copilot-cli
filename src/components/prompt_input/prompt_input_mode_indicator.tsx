import React from 'react'
import { FIGURES } from '../../constants/figures.js'
import { Box } from '../../ink/components/box.js'
import type { ThemeColorKey } from '../design_system/color.js'
import { ThemedText } from '../design_system/themed_text.js'

export type PromptInputVisualMode = 'prompt' | 'bash'

export type PromptInputModeIndicatorProps = {
  mode: PromptInputVisualMode
  isLoading: boolean
  themeColor?: ThemeColorKey
}

export function PromptInputModeIndicator({
  mode,
  isLoading,
  themeColor,
}: PromptInputModeIndicatorProps): React.ReactNode {
  return (
    <Box
      alignItems="flex-start"
      alignSelf="flex-start"
      flexWrap="nowrap"
      justifyContent="flex-start"
    >
      {mode === 'bash' ? (
        <ThemedText color="bashBorder" dimColor={isLoading}>
          !{' '}
        </ThemedText>
      ) : (
        <ThemedText color={themeColor} dimColor={isLoading}>
          {FIGURES.pointer}{' '}
        </ThemedText>
      )}
    </Box>
  )
}
