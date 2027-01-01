import React from 'react'
import { Box } from '../ink/components/box.js'
import { Pane } from './design_system/pane.js'
import { ThemedText } from './design_system/themed_text.js'

export function ClaudeInChromeOnboarding({
  extensionUrl = process.env.COPILOT_CHROME_EXTENSION_URL ??
    'chrome://extensions',
}: {
  extensionUrl?: string
}): React.ReactNode {
  return (
    <Pane color="permission">
      <Box flexDirection="column">
        <ThemedText bold color="permission">
          Browser Extension Setup
        </ThemedText>
        <ThemedText>
          1. Load or enable the browser extension at {extensionUrl}
        </ThemedText>
        <ThemedText>
          2. Launch with `--chrome` or run `/chrome enable`
        </ThemedText>
      </Box>
    </Pane>
  )
}
