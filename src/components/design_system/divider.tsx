import React from 'react'
import { FIGURES } from '../../constants/figures.js'
import { useTerminalSize } from '../../hooks/use_terminal_size.js'
import { Box } from '../../ink/components/box.js'
import { stringWidth } from '../../ink/string_width.js'
import type { ColorValue } from '../../ink/styles.js'
import { ThemedText } from './themed_text.js'

export type DividerProps = {
  width?: number
  title?: string
  char?: string
  dividerChar?: string
  padding?: number
  color?: ColorValue
  titleColor?: ColorValue
  dimColor?: boolean
}

export function Divider({
  width,
  title,
  char,
  dividerChar,
  padding = 0,
  color,
  titleColor,
  dimColor,
}: DividerProps): React.ReactNode {
  const { columns } = useTerminalSize()
  const glyph = char ?? dividerChar ?? FIGURES.line
  const effectiveDim = dimColor ?? color === undefined
  const resolvedWidth = width ?? Math.max(12, columns - padding)
  const safeW = Math.max(4, Math.floor(resolvedWidth))
  if (!title) {
    return (
      <Box>
        <ThemedText color={color} dimColor={effectiveDim}>
          {glyph.repeat(safeW)}
        </ThemedText>
      </Box>
    )
  }

  const label = ` ${title} `
  const labelW = stringWidth(label)
  const remaining = Math.max(0, safeW - labelW)
  const leftW = Math.floor(remaining / 2)
  const rightW = Math.max(0, remaining - leftW)

  return (
    <Box flexDirection="row">
      <ThemedText color={color} dimColor={effectiveDim}>
        {glyph.repeat(leftW)}
      </ThemedText>
      <ThemedText
        color={titleColor ?? color}
        dimColor={titleColor === undefined && effectiveDim}
        bold={Boolean(titleColor)}
      >
        {label}
      </ThemedText>
      <ThemedText color={color} dimColor={effectiveDim}>
        {glyph.repeat(rightW)}
      </ThemedText>
    </Box>
  )
}
