import axios, { type AxiosInstance } from 'axios'
import { getOauthConfig, OAUTH_BETA_HEADER } from '../constants/oauth.js'
import type { SDKMessage } from '../entrypoints/agent_sdk_types.js'
import { resolveOrganizationUuid } from '../services/api/session_ingress.js'
import { getClaudeAiOauthTokens } from '../utilities/auth.js'
import { logForDebugging } from '../utilities/debug.js'
import { parseGitRemote } from '../utilities/detect_repository.js'
import { errorMessage } from '../utilities/errors.js'
import { getDefaultBranch } from '../utilities/git.js'
import { getMainLoopModel } from '../utilities/model/model.js'
import { getClaudeCodeUserAgent } from '../utilities/user_agent.js'
import { toCompatSessionId } from './session_id_compat.js'

function getOAuthHeaders(accessToken: string): Record<string, string> {
  return {
    Authorization: `Bearer ${accessToken}`,
    'Content-Type': 'application/json',
    'anthropic-version': '2023-06-01',
    'anthropic-beta': `${OAUTH_BETA_HEADER},ccr-byoc-2025-07-29`,
    'User-Agent': getClaudeCodeUserAgent(),
  }
}

export type BridgeSessionEvent = {
  type: 'event'
  data: SDKMessage | Record<string, unknown>
}

export async function createBridgeSession({
  environmentId,
  title,
  events,
  gitRepoUrl,
  branch,
  signal,
  baseUrl: baseUrlOverride,
  getAccessToken,
  permissionMode,
  httpClient = axios,
}: {
  environmentId: string
  title?: string
  events: BridgeSessionEvent[]
  gitRepoUrl: string | null
  branch: string
  signal?: AbortSignal
  baseUrl?: string
  getAccessToken?: () => string | undefined
  permissionMode?: string
  httpClient?: AxiosInstance
}): Promise<string | null> {
  const accessToken =
    getAccessToken?.() ?? getClaudeAiOauthTokens()?.accessToken
  if (!accessToken) {
    logForDebugging('[bridge] No access token for session creation')
    return null
  }

  const orgUuid = await resolveOrganizationUuid()
  if (!orgUuid) {
    logForDebugging('[bridge] No org UUID for session creation')
    return null
  }

  const sources: Array<{
    type: 'git_repository'
    url: string
    revision?: string
  }> = []
  const outcomes: Array<{
    type: 'git_repository'
    git_info: { type: 'github'; repo: string; branches: string[] }
  }> = []

  if (gitRepoUrl) {
    const parsed = parseGitRemote(gitRepoUrl)
    if (parsed) {
      const revision = branch || (await getDefaultBranch()) || undefined
      sources.push({
        type: 'git_repository',
        url: `https://${parsed.host}/${parsed.owner}/${parsed.name}`,
        ...(revision ? { revision } : {}),
      })
      outcomes.push({
        type: 'git_repository',
        git_info: {
          type: 'github',
          repo: `${parsed.owner}/${parsed.name}`,
          branches: [`claude/${branch || 'task'}`],
        },
      })
    }
  }

  const requestBody = {
    ...(title !== undefined ? { title } : {}),
    events,
    session_context: {
      sources,
      outcomes,
      model: getMainLoopModel(),
    },
    environment_id: environmentId,
    source: 'remote-control',
    ...(permissionMode ? { permission_mode: permissionMode } : {}),
  }

  const headers = {
    ...getOAuthHeaders(accessToken),
    'anthropic-beta': 'ccr-byoc-2025-07-29',
    'x-organization-uuid': orgUuid,
  }

  const url = `${(baseUrlOverride ?? getOauthConfig().BASE_API_URL).replace(/\/+$/, '')}/v1/sessions`
  try {
    const response = await httpClient.post<{ id?: string }>(url, requestBody, {
      headers,
      signal,
      timeout: 15_000,
      validateStatus: s => s < 500,
    })
    if (
      (response.status === 200 || response.status === 201) &&
      typeof response.data?.id === 'string'
    ) {
      return response.data.id
    }
    logForDebugging(
      `[bridge] Session creation failed with status ${response.status}`,
    )
    return null
  } catch (err: unknown) {
    logForDebugging(
      `[bridge] Session creation request failed: ${errorMessage(err)}`,
    )
    return null
  }
}

export async function getBridgeSession(
  sessionId: string,
  opts?: {
    baseUrl?: string
    getAccessToken?: () => string | undefined
    httpClient?: AxiosInstance
  },
): Promise<{ environment_id?: string; title?: string } | null> {
  const accessToken =
    opts?.getAccessToken?.() ?? getClaudeAiOauthTokens()?.accessToken
  const orgUuid = await resolveOrganizationUuid()
  if (!accessToken || !orgUuid) return null

  const headers = {
    ...getOAuthHeaders(accessToken),
    'anthropic-beta': 'ccr-byoc-2025-07-29',
    'x-organization-uuid': orgUuid,
  }
  const compatId = toCompatSessionId(sessionId)
  const url = `${(opts?.baseUrl ?? getOauthConfig().BASE_API_URL).replace(/\/+$/, '')}/v1/sessions/${encodeURIComponent(compatId)}`
  try {
    const response = await (opts?.httpClient ?? axios).get<{
      environment_id?: string
      title?: string
    }>(url, {
      headers,
      timeout: 10_000,
      validateStatus: s => s < 500,
    })
    return response.status === 200 ? response.data : null
  } catch {
    return null
  }
}

export async function archiveBridgeSession(
  sessionId: string,
  opts?: {
    baseUrl?: string
    getAccessToken?: () => string | undefined
    timeoutMs?: number
    httpClient?: AxiosInstance
  },
): Promise<void> {
  const accessToken =
    opts?.getAccessToken?.() ?? getClaudeAiOauthTokens()?.accessToken
  const orgUuid = await resolveOrganizationUuid()
  if (!accessToken || !orgUuid) return

  const headers = {
    ...getOAuthHeaders(accessToken),
    'anthropic-beta': 'ccr-byoc-2025-07-29',
    'x-organization-uuid': orgUuid,
  }
  const compatId = toCompatSessionId(sessionId)
  const url = `${(opts?.baseUrl ?? getOauthConfig().BASE_API_URL).replace(/\/+$/, '')}/v1/sessions/${encodeURIComponent(compatId)}/archive`
  await (opts?.httpClient ?? axios).post(
    url,
    {},
    {
      headers,
      timeout: opts?.timeoutMs ?? 10_000,
      validateStatus: s => s < 500,
    },
  )
}

export async function updateBridgeSessionTitle(
  sessionId: string,
  title: string,
  opts?: {
    baseUrl?: string
    getAccessToken?: () => string | undefined
    httpClient?: AxiosInstance
  },
): Promise<void> {
  const accessToken =
    opts?.getAccessToken?.() ?? getClaudeAiOauthTokens()?.accessToken
  const orgUuid = await resolveOrganizationUuid()
  if (!accessToken || !orgUuid) return

  const headers = {
    ...getOAuthHeaders(accessToken),
    'anthropic-beta': 'ccr-byoc-2025-07-29',
    'x-organization-uuid': orgUuid,
  }
  const compatId = toCompatSessionId(sessionId)
  const url = `${(opts?.baseUrl ?? getOauthConfig().BASE_API_URL).replace(/\/+$/, '')}/v1/sessions/${encodeURIComponent(compatId)}`
  try {
    await (opts?.httpClient ?? axios).patch(
      url,
      { title },
      { headers, timeout: 10_000, validateStatus: s => s < 500 },
    )
  } catch (err: unknown) {
    logForDebugging(
      `[bridge] Session title update failed: ${errorMessage(err)}`,
    )
  }
}
