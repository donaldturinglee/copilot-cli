import React from 'react'
import { TEARDROP_ASTERISK } from '../../constants/figures.js'
import { Box } from '../../ink/components/box.js'
import { useAnimationFrame } from '../../ink/hooks/use_animation_frame.js'
import type { ColorValue } from '../../ink/styles.js'
import { ThemedText } from './themed_text.js'

const BASE_FRAMES = ['·', '✢', '✳', '✶', TEARDROP_ASTERISK, '✽']
const ASTERISK_FRAMES = [...BASE_FRAMES, ...[...BASE_FRAMES].reverse().slice(1, -1)]

export type LoadingStateProps = {
  message?: string
  label?: string
  subtitle?: string
  bold?: boolean
  dimColor?: boolean
  color?: ColorValue
  animate?: boolean
}

export function LoadingState({
  message,
  label,
  subtitle,
  bold = false,
  dimColor = true,
  color = 'claude',
  animate = true,
}: LoadingStateProps): React.ReactNode {
  const now = useAnimationFrame(120, animate)
  const idx = animate ? Math.floor(now / 120) % ASTERISK_FRAMES.length : 0
  const displayMessage = message ?? label ?? 'Loading…'
  return (
    <Box flexDirection="column">
      <Box flexDirection="row" gap={1}>
        <ThemedText color={color}>{ASTERISK_FRAMES[idx]}</ThemedText>
        <ThemedText bold={bold} dimColor={dimColor}>
          {displayMessage}
        </ThemedText>
      </Box>
      {subtitle ? (
        <Box paddingLeft={2}>
          <ThemedText dimColor>{subtitle}</ThemedText>
        </Box>
      ) : null}
    </Box>
  )
}
