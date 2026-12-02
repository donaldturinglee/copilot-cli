import * as semver from 'semver'
import { getInitialSettings } from './settings/settings.js'
import { isEnvTruthy } from './env_utils.js'

export type AutoUpdateChannel = 'latest' | 'stable'

export function isAutoUpdaterDisabled(): boolean {
  if (isEnvTruthy(process.env.DISABLE_AUTOUPDATER)) return true
  const settings = getInitialSettings() as Record<string, unknown>
  return settings['autoUpdates'] === false
}

export function getAutoUpdateChannel(): AutoUpdateChannel {
  const settings = getInitialSettings() as Record<string, unknown>
  return settings['autoUpdatesChannel'] === 'stable' ? 'stable' : 'latest'
}

export function isNewerVersionAvailable(
  currentVersion: string,
  latestVersion: string,
): boolean {
  const cur = semver.coerce(currentVersion)
  const next = semver.coerce(latestVersion)
  if (!cur || !next) return false
  return semver.gt(next, cur)
}
