import axios, { type AxiosInstance } from 'axios'
import { getOauthConfig, OAUTH_BETA_HEADER } from '../../constants/oauth.js'
import { getClaudeAiOauthTokens } from '../../utilities/auth.js'
import { getClaudeCodeUserAgent } from '../../utilities/user_agent.js'

export type AdminAccessRequest = {
  feature: string
  reason?: string
}

export async function submitAdminAccessRequest(
  req: AdminAccessRequest,
  options?: { baseUrl?: string; httpClient?: AxiosInstance },
): Promise<{ success: boolean; requestId?: string; error?: string }> {
  const token = getClaudeAiOauthTokens()?.accessToken
  if (!token) {
    return { success: false, error: 'Not authenticated with OAuth' }
  }
  const url = `${(options?.baseUrl ?? getOauthConfig().BASE_API_URL).replace(/\/+$/, '')}/api/claude_code/admin_requests`
  try {
    const resp = await (options?.httpClient ?? axios).post<{ id?: string }>(
      url,
      req,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'anthropic-beta': OAUTH_BETA_HEADER,
          'User-Agent': getClaudeCodeUserAgent(),
        },
        timeout: 10_000,
        validateStatus: s => s < 500,
      },
    )
    if (resp.status === 200 || resp.status === 201) {
      return { success: true, requestId: resp.data?.id }
    }
    return { success: false, error: `HTTP ${resp.status}` }
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : String(err),
    }
  }
}
