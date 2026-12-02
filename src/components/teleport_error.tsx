import React from 'react'
import { Box } from '../ink/components/box.js'
import { Text } from '../ink/components/text.js'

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
    <Box flexDirection="column" borderStyle="round" borderColor="red" paddingX={1}>
      <Text bold color="red">
        Teleport Failed
      </Text>
      {sessionId ? <Text dimColor>Session: {sessionId}</Text> : null}
      <Text>{message}</Text>
      {hint ? <Text dimColor>{hint}</Text> : null}
    </Box>
  )
}
