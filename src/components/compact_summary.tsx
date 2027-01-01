import React from 'react'
import { TEARDROP_ASTERISK } from '../constants/figures.js'
import { Box } from '../ink/components/box.js'
import { NoSelect } from '../ink/components/no_select.js'
import { ThemedText } from './design_system/themed_text.js'
import { MessageResponse } from './message_response.js'

export type CompactSummaryProps = {
  messagesSummarized?: number
  preTokens?: number
  summaryText?: string
  width?: number
}

export function CompactSummary({
  messagesSummarized,
  preTokens,
  summaryText,
}: CompactSummaryProps): React.ReactNode {
  const meta: string[] = []
  if (messagesSummarized !== undefined) {
    meta.push(`${messagesSummarized} messages`)
  }
  if (preTokens !== undefined) {
    meta.push(`${preTokens.toLocaleString()} tokens`)
  }
  return (
    <Box flexDirection="column" marginTop={1}>
      <Box flexDirection="row">
        <NoSelect fromLeftEdge minWidth={2} flexShrink={0}>
          <ThemedText dimColor>{TEARDROP_ASTERISK} </ThemedText>
        </NoSelect>
        <ThemedText dimColor>
          Conversation compacted
          {meta.length > 0 ? ` (${meta.join(' · ')})` : ''} (ctrl+o for history)
        </ThemedText>
      </Box>
      {summaryText ? (
        <MessageResponse>
          <ThemedText dimColor>{summaryText}</ThemedText>
        </MessageResponse>
      ) : null}
    </Box>
  )
}
