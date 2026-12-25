import { logEvent } from '../services/analytics/index.js'
import { getGlobalConfig, saveGlobalConfig } from '../utilities/config.js'
import { logError } from '../utilities/log.js'
import {
  getSettingsForSource,
  updateSettingsForSource,
} from '../utilities/settings/settings.js'

/**
 * Migrates user-set `autoUpdates: false` from global config into
 * `userSettings.env.DISABLE_AUTOUPDATER = '1'`.
 */
export function migrateAutoUpdatesToSettings(): void {
  const globalConfig = getGlobalConfig()

  if (
    globalConfig.autoUpdates !== false ||
    globalConfig.autoUpdatesProtectedForNative === true
  ) {
    return
  }

  try {
    const userSettings = getSettingsForSource('userSettings') || {}

    updateSettingsForSource('userSettings', {
      ...userSettings,
      env: {
        ...userSettings.env,
        DISABLE_AUTOUPDATER: '1',
      },
    })

    logEvent('copilot_migrate_autoupdates_to_settings', {
      was_user_preference: true,
      already_had_env_var: Boolean(userSettings.env?.DISABLE_AUTOUPDATER),
    })

    process.env.DISABLE_AUTOUPDATER = '1'

    saveGlobalConfig(current => {
      const updated = { ...current }
      delete updated.autoUpdates
      delete updated.autoUpdatesProtectedForNative
      return updated
    })
  } catch (error) {
    logError(new Error(`Failed to migrate auto-updates: ${error}`))
    logEvent('copilot_migrate_autoupdates_error', { has_error: true })
  }
}
