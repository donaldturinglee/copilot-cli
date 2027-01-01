import React from 'react'
import { BLACK_CIRCLE } from '../constants/figures.js'
import { useBlink } from '../hooks/use_blink.js'
import { NoSelect } from '../ink/components/no_select.js'
import type { ThemeColorKey } from './design_system/color.js'
import { ThemedText } from './design_system/themed_text.js'

export type ToolUseLoaderProps = {
  isError?: boolean
  isUnresolved?: boolean
  shouldAnimate?: boolean
}

export function ToolUseLoader({
  isError = false,
  isUnresolved = true,
  shouldAnimate = true,
}: ToolUseLoaderProps): React.ReactNode {
  const visible = useBlink(500, isUnresolved && shouldAnimate)
  const color: ThemeColorKey | undefined = isUnresolved
    ? undefined
    : isError
      ? 'error'
      : 'success'

  return (
    <NoSelect fromLeftEdge minWidth={2}>
      <ThemedText color={color} dimColor={isUnresolved}>
        {!shouldAnimate || visible || isError || !isUnresolved
          ? BLACK_CIRCLE
          : ' '}
      </ThemedText>
    </NoSelect>
  )
}
