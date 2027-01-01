import React, { useMemo } from 'react'
import { Text } from '../../ink/components/text.js'
import { stringWidth } from '../../ink/string_width.js'
import { getTheme } from '../../utilities/theme.js'
import type { ThemeColorKey } from '../design_system/color.js'
import { ThemedText } from '../design_system/themed_text.js'
import { useTheme } from '../design_system/theme_provider.js'
import type { SpinnerMode } from './types.js'
import {
  ERROR_RED,
  interpolateColor,
  parseRGB,
  toRGBColor,
} from './utils.js'

export type GlimmerMessageProps = {
  message: string
  mode: SpinnerMode
  messageColor: ThemeColorKey
  glimmerIndex: number
  flashOpacity: number
  shimmerColor: ThemeColorKey
  stalledIntensity?: number
}

const GRAPHEME_SEGMENTER = new Intl.Segmenter(undefined, {
  granularity: 'grapheme',
})

export function GlimmerMessage({
  message,
  mode,
  messageColor,
  glimmerIndex,
  flashOpacity,
  shimmerColor,
  stalledIntensity = 0,
}: GlimmerMessageProps): React.ReactNode {
  const [themeName] = useTheme()
  const theme = getTheme(themeName)

  const { segments, messageWidth } = useMemo(() => {
    const segs: Array<{ segment: string; width: number }> = []
    for (const { segment } of GRAPHEME_SEGMENTER.segment(message)) {
      segs.push({ segment, width: stringWidth(segment) })
    }
    return { segments: segs, messageWidth: stringWidth(message) }
  }, [message])

  if (!message) return null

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
      const rgb = toRGBColor(interpolated)
      return (
        <>
          <Text color={rgb}>{message}</Text>
          <Text color={rgb}> </Text>
        </>
      )
    }
    const color: ThemeColorKey = stalledIntensity > 0.5 ? 'error' : messageColor
    return (
      <>
        <ThemedText color={color}>{message}</ThemedText>
        <ThemedText color={color}> </ThemedText>
      </>
    )
  }

  if (mode === 'tool-use') {
    const baseColorStr = theme[messageColor]
    const shimmerColorStr = theme[shimmerColor]
    const baseRGB = baseColorStr ? parseRGB(baseColorStr) : null
    const shimmerRGB = shimmerColorStr ? parseRGB(shimmerColorStr) : null
    if (baseRGB && shimmerRGB) {
      const interpolated = interpolateColor(baseRGB, shimmerRGB, flashOpacity)
      return (
        <>
          <Text color={toRGBColor(interpolated)}>{message}</Text>
          <ThemedText color={messageColor}> </ThemedText>
        </>
      )
    }
    const color: ThemeColorKey =
      flashOpacity > 0.5 ? shimmerColor : messageColor
    return (
      <>
        <ThemedText color={color}>{message}</ThemedText>
        <ThemedText color={messageColor}> </ThemedText>
      </>
    )
  }

  const shimmerStart = glimmerIndex - 1
  const shimmerEnd = glimmerIndex + 1

  if (shimmerStart >= messageWidth || shimmerEnd < 0) {
    return (
      <>
        <ThemedText color={messageColor}>{message}</ThemedText>
        <ThemedText color={messageColor}> </ThemedText>
      </>
    )
  }

  const clampedStart = Math.max(0, shimmerStart)
  let colPos = 0
  let before = ''
  let shim = ''
  let after = ''
  for (const { segment, width } of segments) {
    if (colPos + width <= clampedStart) {
      before += segment
    } else if (colPos > shimmerEnd) {
      after += segment
    } else {
      shim += segment
    }
    colPos += width
  }

  return (
    <>
      {before ? <ThemedText color={messageColor}>{before}</ThemedText> : null}
      <ThemedText color={shimmerColor}>{shim}</ThemedText>
      {after ? <ThemedText color={messageColor}>{after}</ThemedText> : null}
      <ThemedText color={messageColor}> </ThemedText>
    </>
  )
}
