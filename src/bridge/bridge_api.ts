import axios, { type AxiosInstance } from 'axios'
import { extractBridgeErrorDetail } from './debug_utils.js'
import {
  BRIDGE_LOGIN_INSTRUCTION,
  type BridgeApiClient,
  type BridgeConfig,
  type PermissionResponseEvent,
  type WorkResponse,
} from './types.js'

export type BridgeApiDeps = {
  baseUrl: string
  getAccessToken: () => string | undefined
  runnerVersion: string
  onDebug?: (msg: string) => void
  onAuth401?: (staleAccessToken: string) => Promise<boolean>
  getTrustedDeviceToken?: () => string | undefined
  httpClient?: AxiosInstance
}

const BETA_HEADER = 'environments-2025-11-01'
const SAFE_ID_PATTERN = /^[a-zA-Z0-9_-]+$/

export function validateBridgeId(id: string, label: string): string {
  if (!id || !SAFE_ID_PATTERN.test(id)) {
    throw new Error(`Invalid ${label}: contains unsafe characters`)
  }
  return id
}

export class BridgeFatalError extends Error {
  readonly status: number
  readonly errorType: string | undefined

  constructor(message: string, status: number, errorType?: string) {
    super(message)
    this.name = 'BridgeFatalError'
    this.status = status
    this.errorType = errorType
  }
}

export function isExpiredErrorType(errorType: string | undefined): boolean {
  if (!errorType) return false
  return errorType.includes('expired') || errorType.includes('lifetime')
}

export function isSuppressible403(err: BridgeFatalError): boolean {
  if (err.status !== 403) return false
  return (
    err.message.includes('external_poll_sessions') ||
    err.message.includes('environments:manage')
  )
}

function extractDataError(data: unknown): {
  detail?: string
  errorType?: string
} {
  if (!data || typeof data !== 'object') return {}
  const rec = data as {
    error?: { type?: unknown; message?: unknown }
    message?: unknown
  }
  const errorType =
    typeof rec.error?.type === 'string' ? rec.error.type : undefined
  const detail =
    typeof rec.error?.message === 'string'
      ? rec.error.message
      : typeof rec.message === 'string'
        ? rec.message
        : undefined
  return { detail, errorType }
}

function handleErrorStatus(
  status: number,
  data: unknown,
  context: string,
): void {
  if (status === 200 || status === 201 || status === 204) {
    return
  }
  const { detail, errorType } = extractDataError(data)
  switch (status) {
    case 401:
      throw new BridgeFatalError(
        `${context}: Authentication failed (401)${detail ? `: ${detail}` : ''}. ${BRIDGE_LOGIN_INSTRUCTION}`,
        401,
        errorType,
      )
    case 403:
      throw new BridgeFatalError(
        isExpiredErrorType(errorType)
          ? 'Remote Control session has expired. Please restart Remote Control.'
          : `${context}: Access denied (403)${detail ? `: ${detail}` : ''}.`,
        403,
        errorType,
      )
    case 404:
      throw new BridgeFatalError(
        detail ?? `${context}: Not found (404).`,
        404,
        errorType,
      )
    case 410:
      throw new BridgeFatalError(
        detail ?? 'Remote Control session has expired.',
        410,
        errorType ?? 'environment_expired',
      )
    case 429:
      throw new Error(`${context}: Rate limited (429).`)
    default:
      throw new Error(
        `${context}: Failed with status ${status}${detail ? `: ${detail}` : ''}`,
      )
  }
}

export function createBridgeApiClient(deps: BridgeApiDeps): BridgeApiClient {
  const client = deps.httpClient ?? axios
  let consecutiveEmptyPolls = 0

  function debug(msg: string): void {
    deps.onDebug?.(msg)
  }

  function getHeaders(accessToken: string): Record<string, string> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      'anthropic-version': '2023-06-01',
      'anthropic-beta': BETA_HEADER,
      'x-environment-runner-version': deps.runnerVersion,
    }
    const deviceToken = deps.getTrustedDeviceToken?.()
    if (deviceToken) {
      headers['X-Trusted-Device-Token'] = deviceToken
    }
    return headers
  }

  function resolveAuth(): string {
    const accessToken = deps.getAccessToken()
    if (!accessToken) {
      throw new Error(BRIDGE_LOGIN_INSTRUCTION)
    }
    return accessToken
  }

  async function withOAuthRetry<T>(
    fn: (accessToken: string) => Promise<{ status: number; data: T }>,
    context: string,
  ): Promise<{ status: number; data: T }> {
    const accessToken = resolveAuth()
    const response = await fn(accessToken)
    if (response.status !== 401 || !deps.onAuth401) {
      return response
    }
    debug(`[bridge:api] ${context}: 401 received, attempting token refresh`)
    const refreshed = await deps.onAuth401(accessToken)
    if (refreshed) {
      const newToken = resolveAuth()
      return fn(newToken)
    }
    return response
  }

  return {
    async registerBridgeEnvironment(config: BridgeConfig) {
      try {
        const response = await withOAuthRetry(
          token =>
            client.post<{
              environment_id: string
              environment_secret: string
            }>(
              `${deps.baseUrl}/v1/environments/bridge`,
              {
                machine_name: config.machineName,
                directory: config.dir,
                branch: config.branch,
                git_repo_url: config.gitRepoUrl,
                max_sessions: config.maxSessions,
                metadata: { worker_type: config.workerType },
                ...(config.reuseEnvironmentId
                  ? { environment_id: config.reuseEnvironmentId }
                  : {}),
              },
              {
                headers: getHeaders(token),
                timeout: 15_000,
                validateStatus: s => s < 500,
              },
            ),
          'Registration',
        )
        handleErrorStatus(response.status, response.data, 'Registration')
        return response.data
      } catch (err) {
        if (err instanceof BridgeFatalError) throw err
        const detail = extractBridgeErrorDetail(err)
        debug(`[bridge:api] Registration error: ${detail.message}`)
        throw err
      }
    },

    async pollForWork(
      environmentId,
      environmentSecret,
      signal,
      reclaimOlderThanMs,
    ) {
      validateBridgeId(environmentId, 'environmentId')
      const prevEmpty = consecutiveEmptyPolls
      consecutiveEmptyPolls = 0

      const response = await client.get<WorkResponse | null>(
        `${deps.baseUrl}/v1/environments/${environmentId}/work/poll`,
        {
          headers: getHeaders(environmentSecret),
          params:
            reclaimOlderThanMs !== undefined
              ? { reclaim_older_than_ms: reclaimOlderThanMs }
              : undefined,
          timeout: 10_000,
          signal,
          validateStatus: s => s < 500,
        },
      )
      handleErrorStatus(response.status, response.data, 'Poll')
      if (!response.data) {
        consecutiveEmptyPolls = prevEmpty + 1
        return null
      }
      return response.data
    },

    async acknowledgeWork(environmentId, workId, sessionToken) {
      validateBridgeId(environmentId, 'environmentId')
      validateBridgeId(workId, 'workId')
      const response = await client.post(
        `${deps.baseUrl}/v1/environments/${environmentId}/work/${workId}/ack`,
        {},
        {
          headers: getHeaders(sessionToken),
          timeout: 10_000,
          validateStatus: s => s < 500,
        },
      )
      handleErrorStatus(response.status, response.data, 'Acknowledge')
    },

    async stopWork(environmentId, workId, force) {
      validateBridgeId(environmentId, 'environmentId')
      validateBridgeId(workId, 'workId')
      const response = await withOAuthRetry(
        token =>
          client.post(
            `${deps.baseUrl}/v1/environments/${environmentId}/work/${workId}/stop`,
            { force },
            {
              headers: getHeaders(token),
              timeout: 10_000,
              validateStatus: s => s < 500,
            },
          ),
        'StopWork',
      )
      handleErrorStatus(response.status, response.data, 'StopWork')
    },

    async deregisterEnvironment(environmentId) {
      validateBridgeId(environmentId, 'environmentId')
      const response = await withOAuthRetry(
        token =>
          client.delete(
            `${deps.baseUrl}/v1/environments/bridge/${environmentId}`,
            {
              headers: getHeaders(token),
              timeout: 10_000,
              validateStatus: s => s < 500,
            },
          ),
        'Deregister',
      )
      handleErrorStatus(response.status, response.data, 'Deregister')
    },

    async archiveSession(sessionId) {
      validateBridgeId(sessionId, 'sessionId')
      const response = await withOAuthRetry(
        token =>
          client.post(
            `${deps.baseUrl}/v1/sessions/${sessionId}/archive`,
            {},
            {
              headers: getHeaders(token),
              timeout: 10_000,
              validateStatus: s => s < 500,
            },
          ),
        'ArchiveSession',
      )
      if (response.status === 409) return
      handleErrorStatus(response.status, response.data, 'ArchiveSession')
    },

    async reconnectSession(environmentId, sessionId) {
      validateBridgeId(environmentId, 'environmentId')
      validateBridgeId(sessionId, 'sessionId')
      const response = await withOAuthRetry(
        token =>
          client.post(
            `${deps.baseUrl}/v1/environments/${environmentId}/bridge/reconnect`,
            { session_id: sessionId },
            {
              headers: getHeaders(token),
              timeout: 10_000,
              validateStatus: s => s < 500,
            },
          ),
        'ReconnectSession',
      )
      handleErrorStatus(response.status, response.data, 'ReconnectSession')
    },

    async heartbeatWork(environmentId, workId, sessionToken) {
      validateBridgeId(environmentId, 'environmentId')
      validateBridgeId(workId, 'workId')
      const response = await client.post<{
        lease_extended: boolean
        state: string
      }>(
        `${deps.baseUrl}/v1/environments/${environmentId}/work/${workId}/heartbeat`,
        {},
        {
          headers: getHeaders(sessionToken),
          timeout: 10_000,
          validateStatus: s => s < 500,
        },
      )
      handleErrorStatus(response.status, response.data, 'Heartbeat')
      return response.data
    },

    async sendPermissionResponseEvent(sessionId, event, sessionToken) {
      validateBridgeId(sessionId, 'sessionId')
      const response = await client.post(
        `${deps.baseUrl}/v1/sessions/${sessionId}/events`,
        { events: [event] },
        {
          headers: getHeaders(sessionToken),
          timeout: 10_000,
          validateStatus: s => s < 500,
        },
      )
      handleErrorStatus(
        response.status,
        response.data,
        'SendPermissionResponseEvent',
      )
    },
  }
}
