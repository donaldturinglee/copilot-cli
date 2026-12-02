import React from 'react'
import { Box } from '../ink/components/box.js'
import { Text } from '../ink/components/text.js'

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
        <Text color="red">Auto-update failed: {error}</Text>
      </Box>
    )
  }
  if (updatingVersion) {
    return (
      <Box>
        <Text dimColor>Downloading update v{updatingVersion}…</Text>
      </Box>
    )
  }
  if (updatedVersion) {
    return (
      <Box>
        <Text color="green">
          Update v{updatedVersion} installed — restart to apply
        </Text>
      </Box>
    )
  }
  return null
}
