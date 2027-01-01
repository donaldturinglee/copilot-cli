import React from 'react'
import { Box } from '../ink/components/box.js'
import { Pane } from './design_system/pane.js'
import { ThemedText } from './design_system/themed_text.js'

export type TeleportErrorProps = {
  message: string
  sessionId?: string
  hint?: string
}

export function TeleportError({
  message,
  sessionId,
  hint,
}: TeleportErrorProps): React.ReactNode {
  return (
    <Pane color="error">
      <Box flexDirection="column">
        <ThemedText bold color="error">
          Teleport Failed
        </ThemedText>
        {sessionId ? (
          <ThemedText dimColor>Session: {sessionId}</ThemedText>
        ) : null}
        <ThemedText>{message}</ThemedText>
        {hint ? <ThemedText dimColor>{hint}</ThemedText> : null}
      </Box>
    </Pane>
  )
}
