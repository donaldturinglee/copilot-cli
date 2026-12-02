import React from 'react'
import { isAutoUpdaterDisabled } from '../utilities/auto_updater.js'
import { AutoUpdater, type AutoUpdaterProps } from './auto_updater.js'

export function AutoUpdaterWrapper(props: AutoUpdaterProps): React.ReactNode {
  if (isAutoUpdaterDisabled()) {
    return null
  }
  return <AutoUpdater {...props} />
}
