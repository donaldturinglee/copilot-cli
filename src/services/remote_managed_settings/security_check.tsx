import React from 'react'
import { getIsInteractive } from '../../bootstrap/state.js'
import { ManagedSettingsSecurityDialog } from '../../components/managed_settings_security_dialog/managed_settings_security_dialog.js'
import {
  extractDangerousSettings,
  hasDangerousSettings,
  hasDangerousSettingsChanged,
} from '../../components/managed_settings_security_dialog/utils.js'
import { render } from '../../ink.js'
import { gracefulShutdownSync } from '../../utilities/graceful_shutdown.js'
import type { SettingsJson } from '../../utilities/settings/types.js'
import { logEvent } from '../analytics/index.js'

export type SecurityCheckResult = 'approved' | 'rejected' | 'no_check_needed'

export type SecurityPromptApprover = (
  newSettings: SettingsJson,
  cachedSettings: SettingsJson | null,
) => Promise<'approved' | 'rejected'>

let promptApproverOverride: SecurityPromptApprover | null = null
let exitHandlerOverride: ((code: number) => void) | null = null

export function setSecurityPromptApproverForTesting(
  fn: SecurityPromptApprover | null,
): void {
  promptApproverOverride = fn
}

export function setSecurityExitHandlerForTesting(
  fn: ((code: number) => void) | null,
): void {
  exitHandlerOverride = fn
}

export async function checkManagedSettingsSecurity(
  cachedSettings: SettingsJson | null,
  newSettings: SettingsJson | null,
): Promise<SecurityCheckResult> {
  if (
    !newSettings ||
    !hasDangerousSettings(extractDangerousSettings(newSettings))
  ) {
    return 'no_check_needed'
  }

  if (!hasDangerousSettingsChanged(cachedSettings, newSettings)) {
    return 'no_check_needed'
  }

  if (promptApproverOverride) {
    logEvent('copilot_managed_settings_security_dialog_shown', {})
    const decision = await promptApproverOverride(newSettings, cachedSettings)
    logEvent(
      decision === 'approved'
        ? 'copilot_managed_settings_security_dialog_accepted'
        : 'copilot_managed_settings_security_dialog_rejected',
      {},
    )
    return decision
  }

  if (!getIsInteractive()) {
    return 'no_check_needed'
  }

  logEvent('copilot_managed_settings_security_dialog_shown', {})

  return new Promise<SecurityCheckResult>(resolve => {
    const inst = render(
      <ManagedSettingsSecurityDialog
        settings={newSettings}
        onAccept={() => {
          logEvent('copilot_managed_settings_security_dialog_accepted', {})
          inst.unmount()
          resolve('approved')
        }}
        onReject={() => {
          logEvent('copilot_managed_settings_security_dialog_rejected', {})
          inst.unmount()
          resolve('rejected')
        }}
      />,
      { exitOnCtrlC: false },
    )
  })
}

export function handleSecurityCheckResult(result: SecurityCheckResult): boolean {
  if (result === 'rejected') {
    if (exitHandlerOverride) {
      exitHandlerOverride(1)
    } else {
      gracefulShutdownSync(1)
    }
    return false
  }
  return true
}
