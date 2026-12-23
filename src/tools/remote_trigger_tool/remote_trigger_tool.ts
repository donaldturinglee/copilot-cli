/**
 * `RemoteTriggerTool` (`RemoteTrigger`):
 * Manages scheduled remote agent triggers against `/v1/code/triggers` (`list`,
 * `get`, `create`, `update`, `run`) with in-process OAuth/API bearer
 * authentication, strict input validation, and an injectable fetch/transport
 * seam for deterministic unit testing.
 */

import type { ToolResultBlockParam } from '@anthropic-ai/sdk/resources/messages.mjs'
import axios from 'axios'
import { z } from 'zod/v4'
import { getOauthConfig } from '../../constants/oauth.js'
import { getFeatureValueCachedMayBeStale } from '../../services/analytics/growthbook.js'
import {
  buildTool,
  type ToolUseContext,
  type ValidationResult,
} from '../../tool.js'
import {
  checkAndRefreshOauthTokenIfNeeded,
  getAnthropicApiKey,
  getClaudeAiOauthTokens,
  getOrganizationUuid,
} from '../../utilities/auth.js'
import { isEnvTruthy } from '../../utilities/env_utils.js'
import { errorMessage, isAbortError } from '../../utilities/errors.js'
import { getAuthHeaders } from '../../utilities/http.js'
import { lazySchema } from '../../utilities/lazy_schema.js'
import {
  formatUnsupportedCapabilityError,
  supportsFirstPartyAnthropicCloud,
} from '../../utilities/provider_capabilities.js'
import { jsonStringify } from '../../utilities/slow_operations.js'
import {
  REMOTE_TRIGGER_ANTHROPIC_VERSION,
  REMOTE_TRIGGER_TIMEOUT_MS,
  REMOTE_TRIGGER_TOOL_NAME,
  REMOTE_TRIGGERS_API_PATH,
  REMOTE_TRIGGERS_BETA_HEADER,
} from './constants.js'
import { REMOTE_TRIGGER_DESCRIPTION, REMOTE_TRIGGER_PROMPT } from './prompt.js'
import { renderToolResultMessage, renderToolUseMessage } from './ui.js'

export const REMOTE_TRIGGER_ACTIONS = [
  'list',
  'get',
  'create',
  'update',
  'run',
] as const

export type RemoteTriggerAction = (typeof REMOTE_TRIGGER_ACTIONS)[number]

export type RemoteTriggerInput = {
  action: RemoteTriggerAction
  trigger_id?: string
  body?: Record<string, unknown>
}

export type Input = RemoteTriggerInput

export type RemoteTriggerOutput = {
  status: number
  json: string
}

export type Output = RemoteTriggerOutput

export type RemoteTriggerHttpRequest = {
  method: 'GET' | 'POST'
  url: string
  headers: Record<string, string>
  body?: unknown
  signal?: AbortSignal
  timeoutMs: number
}

export type RemoteTriggerHttpResponse = {
  status: number
  data: unknown
}

export type RemoteTriggerTransport = (
  request: RemoteTriggerHttpRequest,
) => Promise<RemoteTriggerHttpResponse>

export type RemoteTriggerFetchFn = (
  url: string,
  init: RequestInit,
) => Promise<Response>

export type RemoteTriggerOverrides = {
  transport?: RemoteTriggerTransport
  fetch?: RemoteTriggerFetchFn
  baseUrl?: string
  getAccessToken?: () =>
    | Promise<string | null | undefined>
    | string
    | null
    | undefined
  getOrganizationUuid?: () =>
    | Promise<string | undefined>
    | string
    | undefined
}

const TRIGGER_ID_PATTERN = /^[\w-]+$/

let activeOverrides: RemoteTriggerOverrides | null = null

/**
 * Injects transport, fetch, baseUrl, or auth overrides for deterministic testing.
 */
export function setRemoteTriggerOverridesForTesting(
  overrides: RemoteTriggerOverrides | null,
): void {
  activeOverrides = overrides
}

/**
 * Convenience helper to inject a mock HTTP transport function in unit tests.
 */
export function setRemoteTriggerTransportForTesting(
  transport: RemoteTriggerTransport | null,
): void {
  activeOverrides = transport ? { ...activeOverrides, transport } : null
}

/**
 * Convenience helper to inject a mock `fetch` implementation in unit tests.
 */
export function setRemoteTriggerFetchForTesting(
  fetchFn: RemoteTriggerFetchFn | null,
): void {
  activeOverrides = fetchFn ? { ...activeOverrides, fetch: fetchFn } : null
}

/**
 * Clears all injected testing overrides for `RemoteTriggerTool`.
 */
export function resetRemoteTriggerOverridesForTesting(): void {
  activeOverrides = null
}

export function isRemoteTriggerEnabled(): boolean {
  if (isEnvTruthy(process.env.COPILOT_CLI_DISABLE_REMOTE_TRIGGER)) {
    return false
  }
  return (
    isEnvTruthy(process.env.COPILOT_CLI_ENABLE_REMOTE_TRIGGER) ||
    process.env.NODE_ENV === 'test' ||
    getFeatureValueCachedMayBeStale('tengu_surreal_dali', false)
  )
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Validates `RemoteTriggerInput` constraints per action (`trigger_id` presence
 * & safe identifier pattern, `body` presence & plain-object check).
 */
export function validateRemoteTriggerInput(
  input: RemoteTriggerInput,
): ValidationResult {
  const { action, trigger_id, body } = input

  if (!REMOTE_TRIGGER_ACTIONS.includes(action)) {
    return {
      result: false,
      message: `Unsupported action '${String(action)}'. Expected one of: ${REMOTE_TRIGGER_ACTIONS.join(', ')}.`,
      errorCode: 1,
    }
  }

  if (trigger_id !== undefined) {
    if (trigger_id.length === 0 || !TRIGGER_ID_PATTERN.test(trigger_id)) {
      return {
        result: false,
        message: `Invalid trigger_id '${trigger_id}'. Only alphanumeric characters, underscores, and hyphens are allowed.`,
        errorCode: 2,
      }
    }
  }

  if (action === 'get' || action === 'update' || action === 'run') {
    if (!trigger_id) {
      return {
        result: false,
        message: `${action} requires trigger_id`,
        errorCode: 3,
      }
    }
  } else if (trigger_id !== undefined) {
    return {
      result: false,
      message: `${action} does not accept trigger_id`,
      errorCode: 4,
    }
  }

  if (action === 'create' || action === 'update') {
    if (!isPlainObject(body)) {
      return {
        result: false,
        message: `${action} requires body`,
        errorCode: 5,
      }
    }
  } else if (body !== undefined && action !== 'run') {
    return {
      result: false,
      message: `${action} does not accept body`,
      errorCode: 6,
    }
  }

  return { result: true }
}

async function resolveBearerToken(
  overrides?: RemoteTriggerOverrides | null,
): Promise<string> {
  if (!overrides && !supportsFirstPartyAnthropicCloud()) {
    throw new Error(
      formatUnsupportedCapabilityError('RemoteTrigger cloud triggers'),
    )
  }

  if (overrides?.getAccessToken) {
    const token = await overrides.getAccessToken()
    if (token && token.trim().length > 0) {
      return token.trim()
    }
    throw new Error(
      'Not authenticated with a claude.ai account or API token. Run /login and try again.',
    )
  }

  await checkAndRefreshOauthTokenIfNeeded()

  const oauthToken = getClaudeAiOauthTokens()?.accessToken
  if (oauthToken) {
    return oauthToken
  }

  const envAuthToken = process.env.ANTHROPIC_AUTH_TOKEN?.trim()
  if (envAuthToken) {
    return envAuthToken
  }

  const apiKey = getAnthropicApiKey()
  if (apiKey) {
    return apiKey
  }

  const fallbackHeaders = getAuthHeaders()
  const authHeader = fallbackHeaders.headers.Authorization
  if (authHeader?.startsWith('Bearer ')) {
    const extracted = authHeader.slice('Bearer '.length).trim()
    if (extracted) return extracted
  }
  const fallbackKey = fallbackHeaders.headers['x-api-key']
  if (fallbackKey) {
    return fallbackKey
  }

  throw new Error(
    'Not authenticated with a claude.ai account or API token. Run /login and try again.',
  )
}

async function resolveOrgUuid(
  overrides?: RemoteTriggerOverrides | null,
): Promise<string | undefined> {
  if (overrides?.getOrganizationUuid) {
    return overrides.getOrganizationUuid()
  }
  if (process.env.COPILOT_CLI_ORGANIZATION_UUID) {
    return process.env.COPILOT_CLI_ORGANIZATION_UUID
  }
  return getOrganizationUuid()
}

async function executeViaFetch(
  fetchFn: RemoteTriggerFetchFn,
  request: RemoteTriggerHttpRequest,
): Promise<RemoteTriggerHttpResponse> {
  const response = await fetchFn(request.url, {
    method: request.method,
    headers: request.headers,
    ...(request.body !== undefined
      ? { body: jsonStringify(request.body) }
      : {}),
    ...(request.signal ? { signal: request.signal } : {}),
  })
  const rawText = await response.text()
  if (!rawText) {
    return { status: response.status, data: null }
  }
  try {
    return { status: response.status, data: JSON.parse(rawText) as unknown }
  } catch {
    return { status: response.status, data: { error: rawText } }
  }
}

async function executeViaAxios(
  request: RemoteTriggerHttpRequest,
): Promise<RemoteTriggerHttpResponse> {
  const response = await axios.request({
    method: request.method,
    url: request.url,
    headers: request.headers,
    data: request.body,
    timeout: request.timeoutMs,
    signal: request.signal,
    validateStatus: () => true,
  })
  return {
    status: response.status,
    data: response.data,
  }
}

/**
 * Executes a `RemoteTrigger` request against `/v1/code/triggers` using either
 * the injected override transport/fetch or the default `axios` client.
 */
export async function executeRemoteTriggerRequest(
  input: RemoteTriggerInput,
  context?: Pick<ToolUseContext, 'abortController'>,
  callOverrides?: RemoteTriggerOverrides,
): Promise<RemoteTriggerOutput> {
  const validation = validateRemoteTriggerInput(input)
  if (!validation.result) {
    throw new Error(validation.message)
  }

  const mergedOverrides: RemoteTriggerOverrides | null =
    callOverrides || activeOverrides
      ? { ...activeOverrides, ...callOverrides }
      : null

  const accessToken = await resolveBearerToken(mergedOverrides)
  const orgUuid = await resolveOrgUuid(mergedOverrides)

  const rawBaseUrl =
    mergedOverrides?.baseUrl ??
    process.env.ANTHROPIC_BASE_URL ??
    getOauthConfig().BASE_API_URL
  const base = `${rawBaseUrl.replace(/\/+$/, '')}${REMOTE_TRIGGERS_API_PATH}`

  const headers: Record<string, string> = {
    Authorization: `Bearer ${accessToken}`,
    'Content-Type': 'application/json',
    'anthropic-version': REMOTE_TRIGGER_ANTHROPIC_VERSION,
    'anthropic-beta': REMOTE_TRIGGERS_BETA_HEADER,
    ...(orgUuid ? { 'x-organization-uuid': orgUuid } : {}),
  }

  const { action, trigger_id, body } = input
  let method: 'GET' | 'POST'
  let url: string
  let requestBody: unknown

  switch (action) {
    case 'list':
      method = 'GET'
      url = base
      break
    case 'get':
      method = 'GET'
      url = `${base}/${encodeURIComponent(trigger_id!)}`
      break
    case 'create':
      method = 'POST'
      url = base
      requestBody = body
      break
    case 'update':
      method = 'POST'
      url = `${base}/${encodeURIComponent(trigger_id!)}`
      requestBody = body
      break
    case 'run':
      method = 'POST'
      url = `${base}/${encodeURIComponent(trigger_id!)}/run`
      requestBody = body ?? {}
      break
  }

  const httpRequest: RemoteTriggerHttpRequest = {
    method,
    url,
    headers,
    ...(requestBody !== undefined ? { body: requestBody } : {}),
    ...(context?.abortController?.signal
      ? { signal: context.abortController.signal }
      : {}),
    timeoutMs: REMOTE_TRIGGER_TIMEOUT_MS,
  }

  let response: RemoteTriggerHttpResponse
  try {
    if (mergedOverrides?.transport) {
      response = await mergedOverrides.transport(httpRequest)
    } else if (mergedOverrides?.fetch) {
      response = await executeViaFetch(mergedOverrides.fetch, httpRequest)
    } else {
      response = await executeViaAxios(httpRequest)
    }
  } catch (err: unknown) {
    if (isAbortError(err)) {
      throw err
    }
    throw new Error(
      `RemoteTrigger ${action} request failed: ${errorMessage(err)}`,
    )
  }

  const serializedJson =
    typeof response.data === 'string'
      ? response.data
      : (jsonStringify(response.data ?? null) ?? 'null')

  return {
    status: response.status,
    json: serializedJson,
  }
}

const inputSchema = lazySchema(
  (): z.ZodType<RemoteTriggerInput> =>
    z.strictObject({
      action: z.enum(REMOTE_TRIGGER_ACTIONS),
      trigger_id: z
        .string()
        .regex(TRIGGER_ID_PATTERN)
        .optional()
        .describe('Required for get, update, and run'),
      body: z
        .record(z.string(), z.unknown())
        .optional()
        .describe('JSON body for create and update'),
    }),
)

const outputSchema = lazySchema(
  (): z.ZodType<RemoteTriggerOutput> =>
    z.object({
      status: z.number(),
      json: z.string(),
    }),
)

export const RemoteTriggerTool = buildTool<
  RemoteTriggerInput,
  RemoteTriggerOutput
>({
  name: REMOTE_TRIGGER_TOOL_NAME,
  searchHint: 'manage scheduled remote agent triggers',
  maxResultSizeChars: 100_000,
  shouldDefer: true,
  get inputSchema(): z.ZodType<RemoteTriggerInput> {
    return inputSchema()
  },
  get outputSchema(): z.ZodType<RemoteTriggerOutput> {
    return outputSchema()
  },
  isEnabled() {
    return isRemoteTriggerEnabled()
  },
  isConcurrencySafe() {
    return true
  },
  isReadOnly(input: RemoteTriggerInput) {
    return input.action === 'list' || input.action === 'get'
  },
  toAutoClassifierInput(input: RemoteTriggerInput) {
    return `RemoteTrigger ${input.action}${input.trigger_id ? ` ${input.trigger_id}` : ''}`
  },
  async description() {
    return REMOTE_TRIGGER_DESCRIPTION
  },
  async prompt() {
    return REMOTE_TRIGGER_PROMPT
  },
  async validateInput(input: RemoteTriggerInput): Promise<ValidationResult> {
    return validateRemoteTriggerInput(input)
  },
  async call(input: RemoteTriggerInput, context: ToolUseContext) {
    const data = await executeRemoteTriggerRequest(input, context)
    return { data }
  },
  mapToolResultToToolResultBlockParam(
    output,
    toolUseId,
  ): ToolResultBlockParam {
    return {
      tool_use_id: toolUseId,
      type: 'tool_result',
      content: `HTTP ${output.status}\n${output.json}`,
    }
  },
  renderToolUseMessage,
  renderToolResultMessage,
})
