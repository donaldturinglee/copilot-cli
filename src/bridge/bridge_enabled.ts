import { checkGateCachedOrBlocking } from '../services/analytics/growthbook.js'
import { getClaudeAiOauthTokens } from '../utilities/auth.js'
import { isEnvTruthy } from '../utilities/env_utils.js'
import { getInitialSettings } from '../utilities/settings/settings.js'

export const BRIDGE_MIN_VERSION = '0.1.0'

/**
 * Checks whether Remote Control Bridge functionality is enabled and allowed
 * in the current environment and settings.
 */
export function isBridgeEnabled(): boolean {
  if (
    isEnvTruthy(process.env.COPILOT_CLI_REMOTE) ||
    isEnvTruthy(process.env.CLAUDE_CODE_REMOTE)
  ) {
    return false
  }

  if (isEnvTruthy(process.env.COPILOT_CLI_DISABLE_BRIDGE)) {
    return false
  }

  const settings = getInitialSettings() as Record<string, unknown>
  if (settings['disableRemoteControl'] === true) {
    return false
  }

  if (
    isEnvTruthy(process.env.COPILOT_CLI_ENABLE_BRIDGE) ||
    settings['remoteControlAtStartup'] === true
  ) {
    return true
  }

  void checkGateCachedOrBlocking
  if (isEnvTruthy(process.env.COPILOT_CLI_TENGU_CCR_BRIDGE_DISABLED)) {
    return false
  }

  return Boolean(getClaudeAiOauthTokens()?.accessToken)
}

export function shouldAutoEnableReplBridge(): boolean {
  if (!isBridgeEnabled()) return false
  const settings = getInitialSettings() as Record<string, unknown>
  return (
    settings['remoteControlAtStartup'] === true ||
    isEnvTruthy(process.env.COPILOT_CLI_REMOTE_CONTROL_AT_STARTUP)
  )
}

export function isBridgePolicyAllowed(): {
  allowed: boolean
  reason?: string
} {
  const settings = getInitialSettings() as Record<string, unknown>
  if (settings['disableRemoteControl'] === true) {
    return {
      allowed: false,
      reason: 'Remote Control is disabled by settings policy.',
    }
  }
  return { allowed: true }
}
