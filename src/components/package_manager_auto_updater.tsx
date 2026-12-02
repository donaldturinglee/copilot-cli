import React from 'react'
import { Text } from '../ink/components/text.js'

export type PackageManagerAutoUpdaterProps = {
  latestVersion?: string | null
  upgradeCommand?: string
}

export function PackageManagerAutoUpdater({
  latestVersion,
  upgradeCommand = 'copilot update',
}: PackageManagerAutoUpdaterProps): React.ReactNode {
  if (!latestVersion) return null
  return (
    <Text dimColor>
      Update available (v{latestVersion}) — run `{upgradeCommand}`
    </Text>
  )
}
