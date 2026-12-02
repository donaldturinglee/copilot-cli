import React from 'react'
import { Box } from '../ink/components/box.js'
import { Text } from '../ink/components/text.js'

export function IdeOnboardingDialog({
  ideName,
}: {
  ideName: string
}): React.ReactNode {
  return (
    <Box borderStyle="round" paddingX={1} flexDirection="column">
      <Text bold color="green">
        Connected to {ideName}
      </Text>
      <Text dimColor>
        Active editor selections and file diffs will sync automatically.
      </Text>
    </Box>
  )
}
