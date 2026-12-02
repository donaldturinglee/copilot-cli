import { useMemo } from 'react'
import {
  isAutoUpdaterDisabled,
  isNewerVersionAvailable,
} from '../utilities/auto_updater.js'

export function useUpdateNotification(
  currentVersion: string,
  latestVersion: string | null,
): { shouldNotify: boolean; message: string | null } {
  return useMemo(() => {
    if (isAutoUpdaterDisabled() || !latestVersion) {
      return { shouldNotify: false, message: null }
    }
    if (!isNewerVersionAvailable(currentVersion, latestVersion)) {
      return { shouldNotify: false, message: null }
    }
    return {
      shouldNotify: true,
      message: `Update available: v${latestVersion} (current v${currentVersion})`,
    }
  }, [currentVersion, latestVersion])
}
