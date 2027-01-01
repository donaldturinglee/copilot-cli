import React, { createContext, useContext } from 'react'
import { useModal } from '../../context/modal_context.js'
import { Box } from '../../ink/components/box.js'
import type { ColorValue } from '../../ink/styles.js'
import { ThemedBox, type ThemedBoxProps } from './themed_box.js'
import { ThemedText } from './themed_text.js'

const InsidePaneContext = createContext(false)

export function useIsInsidePane(): boolean {
  return useContext(InsidePaneContext)
}

export type PaneProps = ThemedBoxProps & {
  color?: ColorValue
  title?: React.ReactNode
  subtitle?: React.ReactNode
  titleColor?: ColorValue
}

/**
 * 1:1 `v1` top-rule `<Pane>` — a terminal region bounded by a single colored
 * top horizontal line (`borderLeft={false}`, `borderRight={false}`,
 * `borderBottom={false}`) with a one-row top gap and horizontal padding.
 */
export function Pane({
  color,
  title,
  subtitle,
  titleColor,
  borderColor = 'promptBorder',
  paddingX = 2,
  children,
  ...rest
}: PaneProps): React.ReactNode {
  const isNested = useIsInsidePane() || useModal().isModalOpen()
  const effectiveColor = color ?? borderColor
  const effectiveTitleColor = titleColor ?? effectiveColor

  const header = title ? (
    <Box flexDirection="row" gap={1} marginBottom={1}>
      <ThemedText bold color={effectiveTitleColor}>
        {title}
      </ThemedText>
      {subtitle ? <ThemedText dimColor>{subtitle}</ThemedText> : null}
    </Box>
  ) : null

  if (isNested) {
    return (
      <Box flexDirection="column" paddingX={1} flexShrink={0}>
        {header}
        {children}
      </Box>
    )
  }

  return (
    <InsidePaneContext.Provider value={true}>
      <ThemedBox
        flexDirection="column"
        borderStyle="round"
        borderColor={effectiveColor}
        borderLeft={false}
        borderRight={false}
        borderBottom={false}
        marginTop={1}
        paddingX={paddingX}
        {...rest}
      >
        {header}
        {children}
      </ThemedBox>
    </InsidePaneContext.Provider>
  )
}
