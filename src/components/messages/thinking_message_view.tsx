import React, { memo } from 'react'
import { Box } from '../../ink/components/box.js'
import { ThemedText } from '../design_system/themed_text.js'
import { Markdown } from '../markdown.js'

export type ThinkingMessageViewProps = {
  thinking: string
  verbose?: boolean
  isStreaming?: boolean
  noTopMargin?: boolean
}

export const ThinkingMessageView = memo(function ThinkingMessageView({
  thinking,
  verbose = false,
  noTopMargin = false,
}: ThinkingMessageViewProps): React.ReactNode {
  const trimmed = thinking.trim()
  if (!trimmed) return null

  const label = '∴ Thinking'
  const topMargin = noTopMargin ? 0 : 1

  if (!verbose) {
    return (
      <Box marginTop={topMargin}>
        <ThemedText dimColor italic>
          {label} (ctrl+o to expand)
        </ThemedText>
      </Box>
    )
  }

  return (
    <Box flexDirection="column" gap={1} marginTop={topMargin} width="100%">
      <ThemedText dimColor italic>
        {label}…
      </ThemedText>
      <Box paddingLeft={2}>
        <Markdown dimColor={true}>{trimmed}</Markdown>
      </Box>
    </Box>
  )
})
