import React from 'react'
import { Text } from '../ink/components/text.js'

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
    <Text color="green">
      ● {ideName ?? 'IDE'}{selSuffix}
    </Text>
  )
}
