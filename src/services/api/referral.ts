import axios, { type AxiosInstance } from 'axios'
import { getOauthConfig, OAUTH_BETA_HEADER } from '../../constants/oauth.js'
import type { ReferralEligibilityResponse } from '../../types/forward.js'
import { getClaudeAiOauthTokens } from '../../utilities/auth.js'
import { getClaudeCodeUserAgent } from '../../utilities/user_agent.js'

export async function fetchReferralEligibility(options?: {
  baseUrl?: string
  httpClient?: AxiosInstance
}): Promise<ReferralEligibilityResponse> {
  const token = getClaudeAiOauthTokens()?.accessToken
  if (!token) return { eligible: false }

  const url = `${(options?.baseUrl ?? getOauthConfig().BASE_API_URL).replace(/\/+$/, '')}/api/claude_code/referral/eligibility`
  try {
    const resp = await (
      options?.httpClient ?? axios
    ).get<ReferralEligibilityResponse>(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        'anthropic-beta': OAUTH_BETA_HEADER,
        'User-Agent': getClaudeCodeUserAgent(),
      },
      timeout: 8_000,
      validateStatus: s => s < 500,
    })
    return resp.status === 200 && resp.data ? resp.data : { eligible: false }
  } catch {
    return { eligible: false }
  }
}
