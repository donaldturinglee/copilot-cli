import React from 'react'
import { AutoUpdater, type AutoUpdaterProps } from './auto_updater.js'

export function NativeAutoUpdater(props: AutoUpdaterProps): React.ReactNode {
  return <AutoUpdater {...props} />
}
