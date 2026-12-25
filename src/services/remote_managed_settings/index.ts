import axios, { type AxiosInstance } from 'axios'
import { createHash } from 'crypto'
import { getOauthConfig, OAUTH_BETA_HEADER } from '../../constants/oauth.js'
import {
  checkAndRefreshOauthTokenIfNeeded,
  getAnthropicApiKeyWithSource,
  getClaudeAiOauthTokens,
} from '../../utilities/auth.js'
import { registerCleanup } from '../../utilities/cleanup_registry.js'
import { logForDebugging } from '../../utilities/debug.js'
import { supportsFirstPartyAnthropicCloud } from '../../utilities/provider_capabilities.js'
import { registerRemoteManagedSettingsProvider } from '../../utilities/settings/settings.js'
import {
  type SettingsJson,
  SettingsSchema,
} from '../../utilities/settings/types.js'
import { jsonStringify } from '../../utilities/slow_operations.js'
import { getClaudeCodeUserAgent } from '../../utilities/user_agent.js'
import {
  checkManagedSettingsSecurity,
  handleSecurityCheckResult,
} from './security_check.js'
import { isRemoteManagedSettingsEligible } from './sync_cache.js'
import {
  _resetRemoteManagedSettingsCacheForTesting,
  clearRemoteManagedSettingsCache,
  getRemoteManagedSettingsCacheEntry,
  getRemoteManagedSettingsSyncFromCache,
  setRemoteManagedSettingsSessionCache,
  writeDiskRemoteSettingsCache,
} from './sync_cache_state.js'
import {
  type RemoteManagedSettingsFetchResult,
  RemoteManagedSettingsResponseSchema,
} from './types.js'

// Wire remote managed settings into Tier 1 of `policySettings`
registerRemoteManagedSettingsProvider(getRemoteManagedSettingsSyncFromCache)

const SETTINGS_TIMEOUT_MS = 10_000
const POLLING_INTERVAL_MS = 60 * 60 * 1000
const LOADING_PROMISE_TIMEOUT_MS = 30_000

let pollingIntervalId: ReturnType<typeof setInterval> | null = null
let loadingCompletePromise: Promise<void> | null = null
let loadingCompleteResolve: (() => void) | null = null

function sortKeysDeep(obj: unknown): unknown {
  if (Array.isArray(obj)) {
    return obj.map(sortKeysDeep)
  }
  if (obj !== null && typeof obj === 'object') {
    const sorted: Record<string, unknown> = {}
    for (const key of Object.keys(obj).sort()) {
      sorted[key] = sortKeysDeep((obj as Record<string, unknown>)[key])
    }
    return sorted
  }
  return obj
}

export function computeChecksumFromSettings(settings: SettingsJson): string {
  const normalized = jsonStringify(sortKeysDeep(settings))
  const hash = createHash('sha256').update(normalized).digest('hex')
  return `sha256:${hash}`
}

export function isEligibleForRemoteManagedSettings(): boolean {
  return isRemoteManagedSettingsEligible()
}

export function initializeRemoteManagedSettingsLoadingPromise(): void {
  if (loadingCompletePromise) return
  if (isRemoteManagedSettingsEligible()) {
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

export async function waitForRemoteManagedSettingsToLoad(): Promise<void> {
  if (loadingCompletePromise) {
    await loadingCompletePromise
  }
}

function getRemoteSettingsAuthHeaders(): Record<string, string> | null {
  try {
    const { key: apiKey } = getAnthropicApiKeyWithSource({
      skipRetrievingKeyFromApiKeyHelper: true,
    })
    if (apiKey) {
      return {
        'x-api-key': apiKey,
        'User-Agent': getClaudeCodeUserAgent(),
      }
    }
  } catch {
    // Fall back to OAuth
  }
  const tokens = getClaudeAiOauthTokens()
  if (tokens?.accessToken) {
    return {
      Authorization: `Bearer ${tokens.accessToken}`,
      'anthropic-beta': OAUTH_BETA_HEADER,
      'User-Agent': getClaudeCodeUserAgent(),
    }
  }
  return null
}

export async function fetchRemoteManagedSettings(options?: {
  baseUrl?: string
  httpClient?: AxiosInstance
  cachedChecksum?: string
  cachedEtag?: string
}): Promise<RemoteManagedSettingsFetchResult> {
  if (
    !options?.httpClient &&
    !options?.baseUrl &&
    !supportsFirstPartyAnthropicCloud()
  ) {
    return {
      success: false,
      error:
        'Remote managed settings are only supported on first-party Anthropic provider',
    }
  }
  if (!options?.httpClient) {
    await checkAndRefreshOauthTokenIfNeeded()
  }
  const headers = getRemoteSettingsAuthHeaders() ?? {
    'User-Agent': getClaudeCodeUserAgent(),
  }
  if (options?.cachedEtag) {
    headers['If-None-Match'] = options.cachedEtag
  } else if (options?.cachedChecksum) {
    headers['If-None-Match'] = `"${options.cachedChecksum}"`
  }

  const endpoint = `${(options?.baseUrl ?? getOauthConfig().BASE_API_URL).replace(/\/+$/, '')}/api/claude_code/settings`
  const client = options?.httpClient ?? axios

  try {
    const response = await client.get(endpoint, {
      headers,
      timeout: SETTINGS_TIMEOUT_MS,
      validateStatus: s => s < 500,
    })

    if (response.status === 304) {
      return { success: true, notModified: true }
    }
    if (response.status === 404 || response.status === 204) {
      return {
        success: true,
        settings: {},
        checksum: computeChecksumFromSettings({}),
      }
    }
    if (response.status !== 200) {
      return {
        success: false,
        error: `HTTP ${response.status}`,
      }
    }

    const parsedEnvelope = RemoteManagedSettingsResponseSchema().safeParse(
      response.data,
    )
    if (!parsedEnvelope.success) {
      return { success: false, error: 'Malformed remote settings payload' }
    }

    const validated = SettingsSchema().safeParse(parsedEnvelope.data.settings)
    const settings: SettingsJson = validated.success
      ? validated.data
      : (parsedEnvelope.data.settings as SettingsJson)
    const etagHeader = response.headers?.['etag']

    return {
      success: true,
      settings,
      checksum: parsedEnvelope.data.checksum,
      etag: typeof etagHeader === 'string' ? etagHeader : undefined,
    }
  } catch (err) {
    logForDebugging(
      `[remote-settings] Fetch failed (fail-open): ${err instanceof Error ? err.message : String(err)}`,
    )
    return {
      success: false,
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

export async function loadRemoteManagedSettings(options?: {
  baseUrl?: string
  httpClient?: AxiosInstance
  skipEligibilityCheck?: boolean
}): Promise<{ applied: boolean; rejected: boolean }> {
  try {
    registerRemoteManagedSettingsProvider(getRemoteManagedSettingsSyncFromCache)
    if (!options?.skipEligibilityCheck && !isRemoteManagedSettingsEligible()) {
      return { applied: false, rejected: false }
    }

    const cached = getRemoteManagedSettingsCacheEntry()
    const fetched = await fetchRemoteManagedSettings({
      baseUrl: options?.baseUrl,
      httpClient: options?.httpClient,
      cachedChecksum: cached?.checksum,
      cachedEtag: cached?.etag,
    })

    if (!fetched.success) {
      return { applied: Boolean(cached), rejected: false }
    }

    if (fetched.notModified && cached) {
      setRemoteManagedSettingsSessionCache(cached)
      return { applied: true, rejected: false }
    }

    const newSettings = fetched.settings ?? {}
    const securityResult = await checkManagedSettingsSecurity(
      cached?.settings ?? null,
      newSettings,
    )
    if (!handleSecurityCheckResult(securityResult)) {
      return { applied: false, rejected: true }
    }

    const entry = {
      checksum: fetched.checksum ?? computeChecksumFromSettings(newSettings),
      etag: fetched.etag,
      settings: newSettings,
      fetchedAt: Date.now(),
    }
    writeDiskRemoteSettingsCache(entry)
    setRemoteManagedSettingsSessionCache(entry)
    return { applied: true, rejected: false }
  } finally {
    if (loadingCompleteResolve) {
      loadingCompleteResolve()
      loadingCompleteResolve = null
    }
  }
}

export function startRemoteManagedSettingsPolling(options?: {
  intervalMs?: number
  baseUrl?: string
  httpClient?: AxiosInstance
}): void {
  stopRemoteManagedSettingsPolling()
  pollingIntervalId = setInterval(() => {
    void loadRemoteManagedSettings({
      baseUrl: options?.baseUrl,
      httpClient: options?.httpClient,
    })
  }, options?.intervalMs ?? POLLING_INTERVAL_MS)
  pollingIntervalId.unref?.()
  registerCleanup(async () => stopRemoteManagedSettingsPolling())
}

export function stopRemoteManagedSettingsPolling(): void {
  if (pollingIntervalId) {
    clearInterval(pollingIntervalId)
    pollingIntervalId = null
  }
}

export {
  _resetRemoteManagedSettingsCacheForTesting,
  clearRemoteManagedSettingsCache,
  getRemoteManagedSettingsSyncFromCache,
  setRemoteManagedSettingsSessionCache,
}
