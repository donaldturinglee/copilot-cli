import React from 'react'
import { ThemedText } from './design_system/themed_text.js'

export function IdeStatusIndicator({
  connected,
  ideName,
  selectionLineCount,
}: {
  connected: boolean
  ideName?: string
  selectionLineCount?: number
}): React.ReactNode {
  if (!connected) return null
  const selSuffix =
    selectionLineCount && selectionLineCount > 0
      ? ` · ${selectionLineCount} lines selected`
      : ''
  return (
    <ThemedText color="ide">
      ● {ideName ?? 'IDE'}
      {selSuffix}
    </ThemedText>
  )
}
