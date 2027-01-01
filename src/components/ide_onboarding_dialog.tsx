import React from 'react'
import { Box } from '../ink/components/box.js'
import { Pane } from './design_system/pane.js'
import { ThemedText } from './design_system/themed_text.js'

export function IdeOnboardingDialog({
  ideName,
}: {
  ideName: string
}): React.ReactNode {
  return (
    <Pane color="success">
      <Box flexDirection="column">
        <ThemedText bold color="success">
          Connected to {ideName}
        </ThemedText>
        <ThemedText dimColor>
          Active editor selections and file diffs will sync automatically.
        </ThemedText>
      </Box>
    </Pane>
  )
}
