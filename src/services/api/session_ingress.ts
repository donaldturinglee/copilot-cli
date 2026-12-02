import axios from 'axios'
import { z } from 'zod/v4'
import { getOauthConfig, OAUTH_BETA_HEADER } from '../../constants/oauth.js'
import {
  checkAndRefreshOauthTokenIfNeeded,
  getClaudeAiOauthTokens,
} from '../../utilities/auth.js'
import { getGlobalConfig } from '../../utilities/config.js'
import { logForDebugging } from '../../utilities/debug.js'
import { getSessionIngressAuthHeaders } from '../../utilities/session_ingress_auth.js'
import { getClaudeCodeUserAgent } from '../../utilities/user_agent.js'

export const CodeSessionSchema = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string().optional().default(''),
  status: z.string(),
  created_at: z.string().optional(),
  updated_at: z.string().optional(),
  environment_id: z.string().nullable().optional(),
  session_context: z
    .object({
      sources: z
        .array(
          z.object({
            type: z.string(),
            url: z.string().optional(),
            revision: z.string().optional(),
          }),
        )
        .optional()
        .default([]),
      outcomes: z
        .array(
          z.object({
            type: z.string(),
            git_info: z
              .object({
                type: z.string(),
                repo: z.string(),
                branches: z.array(z.string()),
              })
              .optional(),
          }),
        )
        .optional()
        .default([]),
      model: z.string().optional(),
    })
    .optional(),
})

export type CodeSession = z.infer<typeof CodeSessionSchema>

const CodeSessionListSchema = z.object({
  data: z.array(CodeSessionSchema),
  has_more: z.boolean().optional(),
})

export function resolveOrganizationUuid(): string | null {
  if (process.env.ANTHROPIC_ORGANIZATION_UUID) {
    return process.env.ANTHROPIC_ORGANIZATION_UUID
  }
  return getGlobalConfig().oauthAccount?.organizationUuid ?? null
}

async function getSessionsApiHeaders(): Promise<{
  headers: Record<string, string>
  orgUuid: string
}> {
  await checkAndRefreshOauthTokenIfNeeded()
  const accessToken = getClaudeAiOauthTokens()?.accessToken
  if (!accessToken) {
    throw new Error('Not logged in with Claude.ai OAuth. Run /login first.')
  }
  const orgUuid = resolveOrganizationUuid()
  if (!orgUuid) {
    throw new Error(
      'Unable to resolve organization UUID for remote session API.',
    )
  }
  return {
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

export async function fetchCodeSessions(options?: {
  limit?: number
  baseUrl?: string
}): Promise<CodeSession[]> {
  const { headers } = await getSessionsApiHeaders()
  const baseUrl = (options?.baseUrl ?? getOauthConfig().BASE_API_URL).replace(
    /\/+$/,
    '',
  )
  const response = await axios.get(`${baseUrl}/v1/sessions`, {
    headers,
    params: { limit: options?.limit ?? 30 },
    timeout: 15_000,
  })
  const parsed = CodeSessionListSchema.safeParse(response.data)
  if (!parsed.success) {
    logForDebugging(
      `[session_ingress] Failed to parse session list: ${parsed.error.message}`,
    )
    return []
  }
  return parsed.data.data
}

export async function fetchCodeSession(
  sessionId: string,
  baseUrl?: string,
): Promise<CodeSession> {
  const { headers } = await getSessionsApiHeaders()
  const apiBase = (baseUrl ?? getOauthConfig().BASE_API_URL).replace(
    /\/+$/,
    '',
  )
  const response = await axios.get(
    `${apiBase}/v1/sessions/${encodeURIComponent(sessionId)}`,
    { headers, timeout: 15_000 },
  )
  return CodeSessionSchema.parse(response.data)
}

export async function fetchSessionLogs(
  sessionIngressBaseUrl: string,
  sessionId: string,
): Promise<unknown[]> {
  const base = sessionIngressBaseUrl.replace(/\/+$/, '')
  const url = `${base}/v1/session_ingress/session/${encodeURIComponent(sessionId)}`
  const headers: Record<string, string> = {
    ...getSessionIngressAuthHeaders(),
    'User-Agent': getClaudeCodeUserAgent(),
  }
  const response = await axios.get(url, { headers, timeout: 20_000 })
  if (
    response.data &&
    typeof response.data === 'object' &&
    'loglines' in response.data &&
    Array.isArray((response.data as { loglines?: unknown[] }).loglines)
  ) {
    return (response.data as { loglines: unknown[] }).loglines
  }
  if (Array.isArray(response.data)) {
    return response.data
  }
  return []
}

export async function appendSessionLogEvents(
  sessionIngressBaseUrl: string,
  sessionId: string,
  events: readonly Record<string, unknown>[],
): Promise<boolean> {
  if (events.length === 0) return true
  const base = sessionIngressBaseUrl.replace(/\/+$/, '')
  const url = `${base}/v1/session_ingress/session/${encodeURIComponent(sessionId)}/events`
  const headers: Record<string, string> = {
    ...getSessionIngressAuthHeaders(),
    'Content-Type': 'application/json',
    'User-Agent': getClaudeCodeUserAgent(),
  }
  const response = await axios.post(
    url,
    { events },
    { headers, timeout: 20_000, validateStatus: () => true },
  )
  return response.status >= 200 && response.status < 300
}
