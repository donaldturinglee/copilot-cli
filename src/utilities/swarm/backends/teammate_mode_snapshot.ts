/**
 * Captures `teammateMode` once at startup so a single session uses a consistent
 * backend mode even if settings or global config change mid-session.
 */

import { getGlobalConfig } from '../../config.js'
import { logForDebugging } from '../../debug.js'
import { getInitialSettings } from '../../settings/settings.js'

export type TeammateMode = 'auto' | 'tmux' | 'in-process'

function isValidTeammateMode(value: unknown): value is TeammateMode {
  return value === 'auto' || value === 'tmux' || value === 'in-process'
}

let cliOverride: TeammateMode | undefined
let capturedMode: TeammateMode | undefined

export function setCliTeammateModeOverride(mode: TeammateMode): void {
  cliOverride = mode
  capturedMode = mode
  logForDebugging(`[TeammateModeSnapshot] CLI override set: ${mode}`)
}

export function getCliTeammateModeOverride(): TeammateMode | undefined {
  return cliOverride
}

export function clearCliTeammateModeOverride(): void {
  cliOverride = undefined
}

function readConfiguredTeammateMode(): TeammateMode {
  if (cliOverride) {
    return cliOverride
  }

  const envMode = process.env.CLAUDE_CODE_TEAMMATE_MODE
  if (isValidTeammateMode(envMode)) {
    return envMode
  }

  try {
    const settings = getInitialSettings() as Record<string, unknown>
    if (isValidTeammateMode(settings.teammateMode)) {
      return settings.teammateMode
    }
  } catch {
    // Settings may not be initialized in isolated unit tests
  }

  try {
    const globalConfig = getGlobalConfig() as unknown as Record<string, unknown>
    if (isValidTeammateMode(globalConfig.teammateMode)) {
      return globalConfig.teammateMode
    }
  } catch {
    // Global config may not be enabled yet
  }

  return 'auto'
}

export function captureTeammateModeSnapshot(): void {
  if (capturedMode !== undefined) {
    return
  }
  capturedMode = readConfiguredTeammateMode()
  logForDebugging(`[TeammateModeSnapshot] Captured mode: ${capturedMode}`)
}

export function getTeammateModeFromSnapshot(): TeammateMode {
  if (cliOverride) {
    return cliOverride
  }
  if (capturedMode !== undefined) {
    return capturedMode
  }
  return readConfiguredTeammateMode()
}

export function resetTeammateModeSnapshotForTesting(): void {
  cliOverride = undefined
  capturedMode = undefined
}
