import memoize from 'lodash-es/memoize.js'
import { join } from 'path'
import { getPlatform } from '../platform.js'

let managedFilePathOverride: string | undefined

export function setManagedFilePathOverrideForTesting(
  override: string | undefined,
): void {
  managedFilePathOverride = override
  getManagedFilePath.cache.clear?.()
  getManagedSettingsDropInDir.cache.clear?.()
}

export const getManagedFilePath = memoize((): string => {
  if (managedFilePathOverride) {
    return managedFilePathOverride
  }
  switch (getPlatform()) {
    case 'macos':
      return '/Library/Application Support/ClaudeCode'
    case 'windows':
      return 'C:\\Program Files\\ClaudeCode'
    default:
      return '/etc/claude-code'
  }
})

export const getManagedSettingsDropInDir = memoize((): string => {
  return join(getManagedFilePath(), 'managed-settings.d')
})
