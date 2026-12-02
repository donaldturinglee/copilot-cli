import axios from 'axios'
import { randomUUID } from 'crypto'
import { getOauthConfig, OAUTH_BETA_HEADER } from '../../constants/oauth.js'
import {
  type CodeSession,
  fetchCodeSession,
  resolveOrganizationUuid,
} from '../../services/api/session_ingress.js'
import {
  checkAndRefreshOauthTokenIfNeeded,
  getClaudeAiOauthTokens,
} from '../auth.js'
import { logForDebugging } from '../debug.js'
import { errorMessage } from '../errors.js'
import { getClaudeCodeUserAgent } from '../user_agent.js'
import type {
  CreateSessionPayload,
  EventsResponse,
  RemoteMessageContent,
  TeleportRemoteResponse,
} from './types.js'

export type { RemoteMessageContent }

export async function buildTeleportHeaders(options?: {
  accessToken?: string
  orgUuid?: string
}): Promise<{
  headers: Record<string, string>
  orgUuid: string
  accessToken: string
}> {
  if (!options?.accessToken) {
    await checkAndRefreshOauthTokenIfNeeded()
  }
  const accessToken =
    options?.accessToken ?? getClaudeAiOauthTokens()?.accessToken
  if (!accessToken) {
    throw new Error('No OAuth access token available for remote session.')
  }
  const orgUuid = options?.orgUuid ?? resolveOrganizationUuid()
  if (!orgUuid) {
    throw new Error('No organization UUID available for remote session.')
  }
  return {
    accessToken,
    orgUuid,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      'anthropic-version': '2023-06-01',
      'anthropic-beta': `${OAUTH_BETA_HEADER},ccr-byoc-2025-07-29`,
      'x-organization-uuid': orgUuid,
      'User-Agent': getClaudeCodeUserAgent(),
    },
  }
}

export async function sendEventToRemoteSession(
  sessionId: string,
  content: RemoteMessageContent,
  options?: { baseUrl?: string; accessToken?: string; orgUuid?: string },
): Promise<boolean> {
  try {
    const { headers } = await buildTeleportHeaders(options)
    const baseUrl = (options?.baseUrl ?? getOauthConfig().BASE_API_URL).replace(
      /\/+$/,
      '',
    )
    const url = `${baseUrl}/v1/sessions/${encodeURIComponent(sessionId)}/events`
    const payload = {
      events: [
        {
          uuid: randomUUID(),
          session_id: sessionId,
          type: 'user',
          parent_tool_use_id: null,
          message: {
            role: 'user',
            content,
          },
        },
      ],
    }

    const response = await axios.post(url, payload, {
      headers,
      timeout: 30_000,
      validateStatus: () => true,
    })

    if (response.status >= 200 && response.status < 300) {
      return true
    }
    logForDebugging(
      `[teleport/api] sendEventToRemoteSession HTTP ${response.status}`,
      { level: 'error' },
    )
    return false
  } catch (err) {
    logForDebugging(
      `[teleport/api] sendEventToRemoteSession error: ${errorMessage(err)}`,
      { level: 'error' },
    )
    return false
  }
}

export async function createRemoteCodeSession(
  payload: CreateSessionPayload,
  options?: {
    baseUrl?: string
    accessToken?: string
    orgUuid?: string
    signal?: AbortSignal
  },
): Promise<TeleportRemoteResponse> {
  const { headers } = await buildTeleportHeaders(options)
  const baseUrl = (options?.baseUrl ?? getOauthConfig().BASE_API_URL).replace(
    /\/+$/,
    '',
  )
  const response = await axios.post<{ id: string; title?: string }>(
    `${baseUrl}/v1/sessions`,
    payload,
    {
      headers,
      timeout: 30_000,
      signal: options?.signal,
    },
  )
  return {
    id: response.data.id,
    title: response.data.title ?? payload.title ?? 'Remote Session',
  }
}

export async function fetchRemoteSessionEvents(
  sessionId: string,
  options?: {
    afterId?: string | null
    limit?: number
    baseUrl?: string
    accessToken?: string
    orgUuid?: string
  },
): Promise<EventsResponse> {
  const { headers } = await buildTeleportHeaders(options)
  const baseUrl = (options?.baseUrl ?? getOauthConfig().BASE_API_URL).replace(
    /\/+$/,
    '',
  )
  const params: Record<string, string | number> = {
    limit: options?.limit ?? 100,
  }
  if (options?.afterId) {
    params['after_id'] = options.afterId
  }
  const response = await axios.get<EventsResponse>(
    `${baseUrl}/v1/sessions/${encodeURIComponent(sessionId)}/events`,
    { headers, params, timeout: 20_000 },
  )
  return {
    data: Array.isArray(response.data?.data) ? response.data.data : [],
    has_more: Boolean(response.data?.has_more),
    first_id: response.data?.first_id ?? null,
    last_id: response.data?.last_id ?? null,
  }
}

export async function archiveRemoteCodeSession(
  sessionId: string,
  options?: { baseUrl?: string; accessToken?: string; orgUuid?: string },
): Promise<boolean> {
  try {
    const { headers } = await buildTeleportHeaders(options)
    const baseUrl = (options?.baseUrl ?? getOauthConfig().BASE_API_URL).replace(
      /\/+$/,
      '',
    )
    const response = await axios.post(
      `${baseUrl}/v1/sessions/${encodeURIComponent(sessionId)}/archive`,
      {},
      { headers, timeout: 15_000, validateStatus: () => true },
    )
    return response.status >= 200 && response.status < 300
  } catch (err) {
    logForDebugging(
      `[teleport/api] archiveRemoteCodeSession failed: ${errorMessage(err)}`,
    )
    return false
  }
}

export async function fetchRemoteSessionDetails(
  sessionId: string,
  baseUrl?: string,
): Promise<CodeSession> {
  return fetchCodeSession(sessionId, baseUrl)
}
