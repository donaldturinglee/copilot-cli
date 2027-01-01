import React from 'react'
import { Box } from '../../ink/components/box.js'
import { Text } from '../../ink/components/text.js'
import { getTheme } from '../../utilities/theme.js'
import type { ThemeColorKey } from '../design_system/color.js'
import { ThemedText } from '../design_system/themed_text.js'
import { useTheme } from '../design_system/theme_provider.js'
import {
  ERROR_RED,
  getDefaultCharacters,
  interpolateColor,
  parseRGB,
  toRGBColor,
} from './utils.js'

const DEFAULT_CHARACTERS = getDefaultCharacters()

export const GLYPH_SPINNER_FRAMES = [
  ...DEFAULT_CHARACTERS,
  ...[...DEFAULT_CHARACTERS].reverse(),
]

const REDUCED_MOTION_DOT = '●'
const REDUCED_MOTION_CYCLE_MS = 2000

export type SpinnerGlyphProps = {
  frame: number
  messageColor: ThemeColorKey
  stalledIntensity?: number
  reducedMotion?: boolean
  time?: number
}

export function SpinnerGlyph({
  frame,
  messageColor,
  stalledIntensity = 0,
  reducedMotion = false,
  time = 0,
}: SpinnerGlyphProps): React.ReactNode {
  const [themeName] = useTheme()
  const theme = getTheme(themeName)

  if (reducedMotion) {
    const isDim = Math.floor(time / (REDUCED_MOTION_CYCLE_MS / 2)) % 2 === 1
    return (
      <Box flexWrap="wrap" height={1} width={2}>
        <ThemedText color={messageColor} dimColor={isDim}>
          {REDUCED_MOTION_DOT}
        </ThemedText>
      </Box>
    )
  }

  const spinnerChar =
    GLYPH_SPINNER_FRAMES[Math.abs(frame) % GLYPH_SPINNER_FRAMES.length]!

  if (stalledIntensity > 0) {
    const baseColorStr = theme[messageColor]
    const baseRGB = baseColorStr ? parseRGB(baseColorStr) : null
    const targetErrorRGB = parseRGB(theme.error) ?? ERROR_RED
    if (baseRGB) {
      const interpolated = interpolateColor(
        baseRGB,
        targetErrorRGB,
        stalledIntensity,
      )
      return (
        <Box flexWrap="wrap" height={1} width={2}>
          <Text color={toRGBColor(interpolated)}>{spinnerChar}</Text>
        </Box>
      )
    }
    const fallbackColor: ThemeColorKey =
      stalledIntensity > 0.5 ? 'error' : messageColor
    return (
      <Box flexWrap="wrap" height={1} width={2}>
        <ThemedText color={fallbackColor}>{spinnerChar}</ThemedText>
      </Box>
    )
  }

  return (
    <Box flexWrap="wrap" height={1} width={2}>
      <ThemedText color={messageColor}>{spinnerChar}</ThemedText>
    </Box>
  )
}
