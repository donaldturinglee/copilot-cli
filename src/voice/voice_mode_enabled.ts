import { getFeatureValueCachedMayBeStale } from '../services/analytics/growthbook.js'
import {
  getClaudeAiOauthTokens,
  isAnthropicAuthEnabled,
} from '../utilities/auth.js'
import { isFeatureEnabled } from '../utilities/feature_flags.js'

export function isVoiceGrowthBookEnabled(): boolean {
  if (!isFeatureEnabled('VOICE_MODE')) {
    return false
  }
  return !getFeatureValueCachedMayBeStale('copilot_amber_quartz_disabled', false)
}

export function hasVoiceAuth(): boolean {
  if (!isAnthropicAuthEnabled()) {
    return false
  }
  return Boolean(getClaudeAiOauthTokens()?.accessToken)
}

export function isVoiceModeEnabled(): boolean {
  return isVoiceGrowthBookEnabled() && hasVoiceAuth()
}
