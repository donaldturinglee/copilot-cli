import axios, { type AxiosInstance } from 'axios'
import { createHash } from 'crypto'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import {
  CLAUDE_AI_INFERENCE_SCOPE,
  getOauthConfig,
  OAUTH_BETA_HEADER,
} from '../../constants/oauth.js'
import {
  checkAndRefreshOauthTokenIfNeeded,
  getAnthropicApiKeyWithSource,
  getClaudeAiOauthTokens,
} from '../../utilities/auth.js'
import { registerCleanup } from '../../utilities/cleanup_registry.js'
import { logForDebugging } from '../../utilities/debug.js'
import { getClaudeConfigHomeDir } from '../../utilities/env_utils.js'
import { safeParseJson } from '../../utilities/json.js'
import { supportsFirstPartyAnthropicCloud } from '../../utilities/provider_capabilities.js'
import { jsonStringify } from '../../utilities/slow_operations.js'
import { getClaudeCodeUserAgent } from '../../utilities/user_agent.js'
import {
  type PolicyLimitsCacheFile,
  type PolicyLimitsFetchResult,
  type PolicyLimitsResponse,
  PolicyLimitsResponseSchema,
} from './types.js'

const CACHE_FILENAME = 'policy-limits.json'
const FETCH_TIMEOUT_MS = 10_000
const POLLING_INTERVAL_MS = 60 * 60 * 1000
const LOADING_PROMISE_TIMEOUT_MS = 30_000

let pollingIntervalId: ReturnType<typeof setInterval> | null = null
let loadingCompletePromise: Promise<void> | null = null
let loadingCompleteResolve: (() => void) | null = null
let sessionCache: PolicyLimitsResponse['restrictions'] | null = null

function getCachePath(): string {
  return join(getClaudeConfigHomeDir(), CACHE_FILENAME)
}

function sortKeysDeep(obj: unknown): unknown {
  if (Array.isArray(obj)) return obj.map(sortKeysDeep)
  if (obj !== null && typeof obj === 'object') {
    const out: Record<string, unknown> = {}
    for (const k of Object.keys(obj).sort()) {
      out[k] = sortKeysDeep((obj as Record<string, unknown>)[k])
    }
    return out
  }
  return obj
}

export function computePolicyChecksum(
  restrictions: PolicyLimitsResponse['restrictions'],
): string {
  const hash = createHash('sha256')
    .update(jsonStringify(sortKeysDeep(restrictions)))
    .digest('hex')
  return `sha256:${hash}`
}

export function isPolicyLimitsEligible(): boolean {
  if (!supportsFirstPartyAnthropicCloud()) return false

  try {
    const { key } = getAnthropicApiKeyWithSource({
      skipRetrievingKeyFromApiKeyHelper: true,
    })
    if (key) return true
  } catch {
    // Check OAuth below
  }

  const tokens = getClaudeAiOauthTokens()
  if (!tokens?.accessToken) return false
  return Boolean(tokens.scopes?.includes(CLAUDE_AI_INFERENCE_SCOPE))
}

export function initializePolicyLimitsLoadingPromise(): void {
  if (loadingCompletePromise) return
  if (isPolicyLimitsEligible()) {
    loadingCompletePromise = new Promise(resolve => {
      loadingCompleteResolve = resolve
      const t = setTimeout(() => {
        if (loadingCompleteResolve) {
          loadingCompleteResolve()
          loadingCompleteResolve = null
        }
      }, LOADING_PROMISE_TIMEOUT_MS)
      t.unref?.()
    })
  }
}

export async function waitForPolicyLimitsToLoad(): Promise<void> {
  if (loadingCompletePromise) {
    await loadingCompletePromise
  }
}

function readDiskCache(): PolicyLimitsCacheFile | null {
  try {
    const raw = readFileSync(getCachePath(), 'utf8')
    const parsed = safeParseJson(raw, false) as Partial<PolicyLimitsCacheFile> | null
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      !parsed.restrictions ||
      typeof parsed.restrictions !== 'object'
    ) {
      return null
    }
    return {
      etag: typeof parsed.etag === 'string' ? parsed.etag : undefined,
      checksum: typeof parsed.checksum === 'string' ? parsed.checksum : '',
      restrictions: parsed.restrictions,
      fetchedAt: typeof parsed.fetchedAt === 'number' ? parsed.fetchedAt : 0,
    }
  } catch {
    return null
  }
}

function writeDiskCache(entry: PolicyLimitsCacheFile): void {
  const p = getCachePath()
  try {
    mkdirSync(dirname(p), { recursive: true })
    writeFileSync(p, JSON.stringify(entry, null, 2) + '\n', 'utf8')
  } catch {
    // Fail-open
  }
}

export async function fetchPolicyLimits(options?: {
  baseUrl?: string
  httpClient?: AxiosInstance
  cachedEtag?: string
}): Promise<PolicyLimitsFetchResult> {
  if (
    !options?.httpClient &&
    !options?.baseUrl &&
    !supportsFirstPartyAnthropicCloud()
  ) {
    return {
      success: true,
      restrictions: {},
      checksum: computePolicyChecksum({}),
    }
  }
  if (!options?.httpClient) {
    await checkAndRefreshOauthTokenIfNeeded()
  }

  const headers: Record<string, string> = {
    'User-Agent': getClaudeCodeUserAgent(),
  }
  try {
    const { key } = getAnthropicApiKeyWithSource({
      skipRetrievingKeyFromApiKeyHelper: true,
    })
    if (key) headers['x-api-key'] = key
  } catch {
    // Ignore
  }
  if (!headers['x-api-key']) {
    const tokens = getClaudeAiOauthTokens()
    if (tokens?.accessToken) {
      headers['Authorization'] = `Bearer ${tokens.accessToken}`
      headers['anthropic-beta'] = OAUTH_BETA_HEADER
    }
  }
  if (options?.cachedEtag) {
    headers['If-None-Match'] = options.cachedEtag
  }

  const url = `${(options?.baseUrl ?? getOauthConfig().BASE_API_URL).replace(/\/+$/, '')}/api/claude_code/policy_limits`
  const client = options?.httpClient ?? axios

  try {
    const response = await client.get(url, {
      headers,
      timeout: FETCH_TIMEOUT_MS,
      validateStatus: s => s < 500,
    })
    if (response.status === 304) {
      return { success: true, notModified: true }
    }
    if (response.status === 404 || response.status === 204) {
      return { success: true, restrictions: {}, checksum: computePolicyChecksum({}) }
    }
    if (response.status !== 200) {
      return { success: false, error: `HTTP ${response.status}` }
    }
    const parsed = PolicyLimitsResponseSchema().safeParse(response.data)
    if (!parsed.success) {
      return { success: false, error: 'Malformed policy limits payload' }
    }
    const etag = response.headers?.['etag']
    return {
      success: true,
      restrictions: parsed.data.restrictions,
      etag: typeof etag === 'string' ? etag : undefined,
      checksum: computePolicyChecksum(parsed.data.restrictions),
    }
  } catch (err) {
    logForDebugging(
      `[policy-limits] Fetch failed (fail-open): ${err instanceof Error ? err.message : String(err)}`,
    )
    return {
      success: false,
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

/**
 * Loads policy limits (fail-open: network/5xx errors leave restrictions empty or
 * fall back to disk cache without blocking startup).
 */
export async function loadPolicyLimits(options?: {
  baseUrl?: string
  httpClient?: AxiosInstance
  skipEligibilityCheck?: boolean
}): Promise<PolicyLimitsResponse['restrictions']> {
  try {
    if (!options?.skipEligibilityCheck && !isPolicyLimitsEligible()) {
      return {}
    }

    const disk = readDiskCache()
    const fetched = await fetchPolicyLimits({
      baseUrl: options?.baseUrl,
      httpClient: options?.httpClient,
      cachedEtag: disk?.etag,
    })

    if (!fetched.success) {
      sessionCache = disk?.restrictions ?? {}
      return sessionCache
    }

    if (fetched.notModified && disk) {
      sessionCache = disk.restrictions
      return sessionCache
    }

    const restrictions = fetched.restrictions ?? {}
    sessionCache = restrictions
    writeDiskCache({
      etag: fetched.etag,
      checksum: fetched.checksum ?? computePolicyChecksum(restrictions),
      restrictions,
      fetchedAt: Date.now(),
    })
    return restrictions
  } finally {
    if (loadingCompleteResolve) {
      loadingCompleteResolve()
      loadingCompleteResolve = null
    }
  }
}

/**
 * Fail-open check: returns `true` unless the policy explicitly sets `allowed: false`.
 */
export function isPolicyAllowed(policyKey: string): boolean {
  const active = sessionCache ?? readDiskCache()?.restrictions ?? null
  if (!active) return true
  const entry = active[policyKey]
  if (!entry) return true
  return entry.allowed !== false
}

export function setPolicyLimitsForTesting(
  restrictions: PolicyLimitsResponse['restrictions'] | null,
): void {
  sessionCache = restrictions
}

export function clearPolicyLimitsCache(): void {
  sessionCache = null
  try {
    rmSync(getCachePath(), { force: true })
  } catch {
    // Ignore
  }
}

export function stopBackgroundPolling(): void {
  if (pollingIntervalId) {
    clearInterval(pollingIntervalId)
    pollingIntervalId = null
  }
}

export function startPolicyLimitsPolling(options?: {
  intervalMs?: number
  baseUrl?: string
  httpClient?: AxiosInstance
}): void {
  stopBackgroundPolling()
  pollingIntervalId = setInterval(() => {
    void loadPolicyLimits(options)
  }, options?.intervalMs ?? POLLING_INTERVAL_MS)
  pollingIntervalId.unref?.()
  registerCleanup(async () => stopBackgroundPolling())
}

export function _resetPolicyLimitsForTesting(): void {
  stopBackgroundPolling()
  sessionCache = null
  loadingCompletePromise = null
  loadingCompleteResolve = null
}
