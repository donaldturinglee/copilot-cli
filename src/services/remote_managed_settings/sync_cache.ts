import {
  getAnthropicApiKeyWithSource,
  getClaudeAiOauthTokens,
  getSubscriptionType,
} from '../../utilities/auth.js'
import {
  getApiProvider,
  isFirstPartyAnthropicBaseUrl,
} from '../../utilities/model/providers.js'
import { _resetRemoteManagedSettingsCacheForTesting } from './sync_cache_state.js'

export function isRemoteManagedSettingsEligible(): boolean {
  if (getApiProvider() !== 'firstParty') {
    return false
  }
  if (!isFirstPartyAnthropicBaseUrl()) {
    return false
  }

  try {
    const { key } = getAnthropicApiKeyWithSource({
      skipRetrievingKeyFromApiKeyHelper: true,
    })
    if (key) {
      return true
    }
  } catch {
    // Fall through to OAuth check
  }

  const tokens = getClaudeAiOauthTokens()
  if (!tokens?.accessToken) {
    return false
  }

  const sub = getSubscriptionType()
  return sub === 'enterprise' || sub === 'team'
}

export function resetSyncCache(): void {
  _resetRemoteManagedSettingsCacheForTesting()
}
