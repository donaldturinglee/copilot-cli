import axios, { type AxiosInstance } from 'axios'
import { getOauthConfig, OAUTH_BETA_HEADER } from '../../constants/oauth.js'
import { getClaudeAiOauthTokens } from '../../utilities/auth.js'
import { getClaudeCodeUserAgent } from '../../utilities/user_agent.js'

export type GroveConfigResponse = {
  notice_is_grace_period?: boolean
  domain_excluded?: boolean
}

export async function fetchGrovePreferences(options?: {
  baseUrl?: string
  httpClient?: AxiosInstance
}): Promise<GroveConfigResponse | null> {
  const token = getClaudeAiOauthTokens()?.accessToken
  if (!token) return null
  const url = `${(options?.baseUrl ?? getOauthConfig().BASE_API_URL).replace(/\/+$/, '')}/api/claude_code/grove`
  try {
    const resp = await (options?.httpClient ?? axios).get<GroveConfigResponse>(
      url,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          'anthropic-beta': OAUTH_BETA_HEADER,
          'User-Agent': getClaudeCodeUserAgent(),
        },
        timeout: 8_000,
        validateStatus: s => s < 500,
      },
    )
    return resp.status === 200 ? resp.data : null
  } catch {
    return null
  }
}
