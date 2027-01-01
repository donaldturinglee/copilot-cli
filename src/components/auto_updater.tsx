import React from 'react'
import { Box } from '../ink/components/box.js'
import { ThemedText } from './design_system/themed_text.js'

export type AutoUpdaterProps = {
  updatingVersion?: string | null
  updatedVersion?: string | null
  error?: string | null
}

export function AutoUpdater({
  updatingVersion,
  updatedVersion,
  error,
}: AutoUpdaterProps): React.ReactNode {
  if (error) {
    return (
      <Box>
        <ThemedText color="error">Auto-update failed: {error}</ThemedText>
      </Box>
    )
  }
  if (updatingVersion) {
    return (
      <Box>
        <ThemedText dimColor>
          Downloading update v{updatingVersion}…
        </ThemedText>
      </Box>
    )
  }
  if (updatedVersion) {
    return (
      <Box>
        <ThemedText color="success">
          Update v{updatedVersion} installed — restart to apply
        </ThemedText>
      </Box>
    )
  }
  return null
}
