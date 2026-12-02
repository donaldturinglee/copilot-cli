import React from 'react'
import { Box } from '../ink/components/box.js'
import { Text } from '../ink/components/text.js'

export function ClaudeInChromeOnboarding({
  extensionUrl = 'https://claude.ai/chrome',
}: {
  extensionUrl?: string
}): React.ReactNode {
  return (
    <Box flexDirection="column" borderStyle="round" paddingX={1}>
      <Text bold color="cyan">
        Claude in Chrome Setup
      </Text>
      <Text>1. Install the browser extension from {extensionUrl}</Text>
      <Text>2. Launch with `--chrome` or run `/chrome enable`</Text>
    </Box>
  )
}
