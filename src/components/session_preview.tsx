import React from 'react'
import { Box } from '../ink/components/box.js'
import type { LogOption } from '../types/logs.js'
import { ThemedBox } from './design_system/themed_box.js'
import { ThemedText } from './design_system/themed_text.js'

export type SessionPreviewProps = {
  session: LogOption | null
}

function formatModifiedLabel(modified: unknown): string | null {
  if (modified instanceof Date && !Number.isNaN(modified.getTime())) {
    return modified.toLocaleString()
  }
  if (typeof modified === 'number' && Number.isFinite(modified)) {
    return new Date(modified).toLocaleString()
  }
  if (typeof modified === 'string' && modified.trim()) {
    const d = new Date(modified)
    return Number.isNaN(d.getTime()) ? modified : d.toLocaleString()
  }
  return null
}

export function SessionPreview({
  session,
}: SessionPreviewProps): React.ReactNode {
  if (!session) return null
  const modifiedLabel = formatModifiedLabel(
    (session as { modified?: unknown }).modified,
  )

  return (
    <ThemedBox
      borderStyle="dashed"
      borderColor="subtle"
      borderLeft={false}
      borderRight={false}
      paddingX={1}
      flexDirection="column"
    >
      <ThemedText bold>
        {session.customTitle ?? session.summary ?? session.firstPrompt}
      </ThemedText>
      <Box flexDirection="row" gap={2}>
        <ThemedText dimColor>Messages: {session.messageCount}</ThemedText>
        {modifiedLabel ? (
          <ThemedText dimColor>Modified: {modifiedLabel}</ThemedText>
        ) : null}
        {session.gitBranch ? (
          <ThemedText color="suggestion">branch: {session.gitBranch}</ThemedText>
        ) : null}
      </Box>
    </ThemedBox>
  )
}
