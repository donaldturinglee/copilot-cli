import axios, { type AxiosInstance } from 'axios'
import { getOauthConfig, OAUTH_BETA_HEADER } from '../../constants/oauth.js'
import { getClaudeAiOauthTokens } from '../../utilities/auth.js'
import { getClaudeCodeUserAgent } from '../../utilities/user_agent.js'

let cachedOptOut: boolean | null = null

export async function checkMetricsOptOut(options?: {
  baseUrl?: string
  httpClient?: AxiosInstance
  forceRefresh?: boolean
}): Promise<boolean> {
  if (cachedOptOut !== null && !options?.forceRefresh) {
    return cachedOptOut
  }
  const token = getClaudeAiOauthTokens()?.accessToken
  if (!token) return false

  const url = `${(options?.baseUrl ?? getOauthConfig().BASE_API_URL).replace(/\/+$/, '')}/api/claude_code/metrics_opt_out`
  try {
    const resp = await (options?.httpClient ?? axios).get<{
      opted_out?: boolean
    }>(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        'anthropic-beta': OAUTH_BETA_HEADER,
        'User-Agent': getClaudeCodeUserAgent(),
      },
      timeout: 5_000,
      validateStatus: s => s < 500,
    })
    if (resp.status === 200 && typeof resp.data?.opted_out === 'boolean') {
      cachedOptOut = resp.data.opted_out
      return cachedOptOut
    }
  } catch {
    // Fail-open
  }
  return false
}

export function resetMetricsOptOutCacheForTesting(): void {
  cachedOptOut = null
}
