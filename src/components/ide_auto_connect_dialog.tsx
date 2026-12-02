import React from 'react'
import { Box } from '../ink/components/box.js'
import { Text } from '../ink/components/text.js'

export function IdeAutoConnectDialog({
  ideName,
}: {
  ideName: string
}): React.ReactNode {
  return (
    <Box borderStyle="round" paddingX={1} flexDirection="column">
      <Text bold color="cyan">
        Connect to {ideName}?
      </Text>
      <Text dimColor>Enable automatic IDE connection for selection & diff sync.</Text>
    </Box>
  )
}
