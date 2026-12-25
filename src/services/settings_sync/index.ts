import axios, { type AxiosInstance } from 'axios'
import { mkdir, readFile, stat, writeFile } from 'fs/promises'
import pickBy from 'lodash-es/pickBy.js'
import { dirname, join } from 'path'
import { getIsInteractive, getOriginalCwd } from '../../bootstrap/state.js'
import {
  CLAUDE_AI_INFERENCE_SCOPE,
  getOauthConfig,
  OAUTH_BETA_HEADER,
} from '../../constants/oauth.js'
import {
  checkAndRefreshOauthTokenIfNeeded,
  getClaudeAiOauthTokens,
} from '../../utilities/auth.js'
import { getMemoryPath } from '../../utilities/config.js'
import { logForDiagnosticsNoPII } from '../../utilities/diag_logs.js'
import { getRepoRemoteHash } from '../../utilities/git.js'
import { supportsFirstPartyAnthropicCloud } from '../../utilities/provider_capabilities.js'
import { markInternalWrite } from '../../utilities/settings/internal_writes.js'
import { getSettingsFilePathForSource } from '../../utilities/settings/settings.js'
import { resetSettingsCache } from '../../utilities/settings/settings_cache.js'
import { getClaudeCodeUserAgent } from '../../utilities/user_agent.js'
import { getFeatureValueCachedMayBeStale } from '../analytics/growthbook.js'
import { logEvent } from '../analytics/index.js'
import {
  type SettingsSyncFetchResult,
  type SettingsSyncUploadResult,
  SYNC_KEYS,
  UserSyncDataSchema,
} from './types.js'

export { SYNC_KEYS, type SettingsSyncFetchResult, type SettingsSyncUploadResult }

export const SETTINGS_SYNC_MAX_FILE_SIZE_BYTES = 500 * 1024
const SETTINGS_SYNC_TIMEOUT_MS = 10_000

let downloadPromise: Promise<boolean> | null = null

export function _resetDownloadPromiseForTesting(): void {
  downloadPromise = null
}

function isUsingOauthForSync(): boolean {
  if (!supportsFirstPartyAnthropicCloud()) return false
  const tokens = getClaudeAiOauthTokens()
  return Boolean(
    tokens?.accessToken && tokens.scopes?.includes(CLAUDE_AI_INFERENCE_SCOPE),
  )
}

function resolveLocalSyncMap(projectId?: string): Record<string, string> {
  const map: Record<string, string> = {}
  const userSettingsPath = getSettingsFilePathForSource('userSettings')
  if (userSettingsPath) {
    map[SYNC_KEYS.USER_SETTINGS] = userSettingsPath
  }
  map[SYNC_KEYS.USER_MEMORY] = getMemoryPath('User')

  if (projectId) {
    const localSettingsPath = getSettingsFilePathForSource('localSettings')
    if (localSettingsPath) {
      map[SYNC_KEYS.projectSettings(projectId)] = localSettingsPath
    }
    map[SYNC_KEYS.projectMemory(projectId)] = join(
      getOriginalCwd(),
      'INSTRUCTIONS.local.md',
    )
  }
  return map
}

/**
 * Reads eligible local settings/memory files, enforcing the 500KB per-file limit.
 */
export async function buildEntriesFromLocalFiles(
  projectId?: string,
  fileMapOverride?: Record<string, string>,
): Promise<Record<string, string>> {
  const fileMap = fileMapOverride ?? resolveLocalSyncMap(projectId)
  const entries: Record<string, string> = {}

  for (const [syncKey, filePath] of Object.entries(fileMap)) {
    try {
      const st = await stat(filePath)
      if (!st.isFile() || st.size > SETTINGS_SYNC_MAX_FILE_SIZE_BYTES) {
        continue
      }
      const content = await readFile(filePath, 'utf8')
      entries[syncKey] = content
    } catch {
      // Skip missing/unreadable files
    }
  }
  return entries
}

export async function applyRemoteEntriesToLocal(
  entries: Record<string, string>,
  projectId?: string,
  fileMapOverride?: Record<string, string>,
): Promise<number> {
  const fileMap = fileMapOverride ?? resolveLocalSyncMap(projectId)
  let applied = 0

  for (const [syncKey, content] of Object.entries(entries)) {
    const targetPath = fileMap[syncKey]
    if (!targetPath) continue
    const byteLen = Buffer.byteLength(content, 'utf8')
    if (byteLen > SETTINGS_SYNC_MAX_FILE_SIZE_BYTES) continue

    await mkdir(dirname(targetPath), { recursive: true })
    markInternalWrite(targetPath)
    await writeFile(targetPath, content, 'utf8')
    applied += 1
  }

  if (applied > 0) {
    resetSettingsCache()
  }
  return applied
}

export async function fetchUserSettings(options?: {
  baseUrl?: string
  httpClient?: AxiosInstance
  accessToken?: string
}): Promise<SettingsSyncFetchResult> {
  if (
    !options?.httpClient &&
    !options?.baseUrl &&
    !options?.accessToken &&
    !supportsFirstPartyAnthropicCloud()
  ) {
    return {
      success: false,
      error: 'Settings sync is only available for first-party Anthropic cloud',
      skipRetry: true,
    }
  }
  if (!options?.httpClient && !options?.accessToken) {
    await checkAndRefreshOauthTokenIfNeeded()
  }
  const token = options?.accessToken ?? getClaudeAiOauthTokens()?.accessToken
  if (!token) {
    return { success: false, error: 'Missing OAuth token', skipRetry: true }
  }

  const url = `${(options?.baseUrl ?? getOauthConfig().BASE_API_URL).replace(/\/+$/, '')}/api/claude_code/user_settings`
  const client = options?.httpClient ?? axios

  try {
    const response = await client.get(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        'anthropic-beta': OAUTH_BETA_HEADER,
        'User-Agent': getClaudeCodeUserAgent(),
      },
      timeout: SETTINGS_SYNC_TIMEOUT_MS,
      validateStatus: s => s < 500,
    })

    if (response.status === 404) {
      return { success: true, isEmpty: true }
    }
    if (response.status !== 200) {
      return { success: false, error: `HTTP ${response.status}` }
    }

    const parsed = UserSyncDataSchema().safeParse(response.data)
    if (!parsed.success) {
      return { success: false, error: 'Invalid user_settings schema' }
    }
    return { success: true, data: parsed.data }
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

export async function uploadUserSettings(
  changedEntries: Record<string, string>,
  options?: {
    baseUrl?: string
    httpClient?: AxiosInstance
    accessToken?: string
  },
): Promise<SettingsSyncUploadResult> {
  if (
    !options?.httpClient &&
    !options?.baseUrl &&
    !options?.accessToken &&
    !supportsFirstPartyAnthropicCloud()
  ) {
    return {
      success: false,
      error: 'Settings sync is only available for first-party Anthropic cloud',
    }
  }
  for (const [key, val] of Object.entries(changedEntries)) {
    if (Buffer.byteLength(val, 'utf8') > SETTINGS_SYNC_MAX_FILE_SIZE_BYTES) {
      return {
        success: false,
        error: `Entry ${key} exceeds 500KB limit`,
      }
    }
  }

  if (!options?.httpClient && !options?.accessToken) {
    await checkAndRefreshOauthTokenIfNeeded()
  }
  const token = options?.accessToken ?? getClaudeAiOauthTokens()?.accessToken
  if (!token) {
    return { success: false, error: 'Missing OAuth token' }
  }

  const url = `${(options?.baseUrl ?? getOauthConfig().BASE_API_URL).replace(/\/+$/, '')}/api/claude_code/user_settings`
  const client = options?.httpClient ?? axios

  try {
    const response = await client.put<{
      checksum?: string
      lastModified?: string
    }>(
      url,
      { content: { entries: changedEntries } },
      {
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'anthropic-beta': OAUTH_BETA_HEADER,
          'User-Agent': getClaudeCodeUserAgent(),
        },
        timeout: SETTINGS_SYNC_TIMEOUT_MS,
        validateStatus: s => s < 500,
      },
    )
    if (response.status !== 200 && response.status !== 201) {
      return { success: false, error: `HTTP ${response.status}` }
    }
    return {
      success: true,
      checksum: response.data?.checksum,
      lastModified: response.data?.lastModified,
    }
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

export async function syncLocalSettingsIncremental(options?: {
  baseUrl?: string
  httpClient?: AxiosInstance
  accessToken?: string
  projectId?: string
  fileMapOverride?: Record<string, string>
}): Promise<{ uploadedKeys: string[]; skippedNoChange: boolean }> {
  const remoteResult = await fetchUserSettings(options)
  if (!remoteResult.success) {
    return { uploadedKeys: [], skippedNoChange: false }
  }
  const projectId = options?.projectId ?? (await getRepoRemoteHash())
  const localEntries = await buildEntriesFromLocalFiles(
    projectId,
    options?.fileMapOverride,
  )
  const remoteEntries = remoteResult.isEmpty
    ? {}
    : (remoteResult.data?.content.entries ?? {})
  const changed = pickBy(
    localEntries,
    (val, key) => remoteEntries[key] !== val,
  )
  const keys = Object.keys(changed)
  if (keys.length === 0) {
    return { uploadedKeys: [], skippedNoChange: true }
  }
  const res = await uploadUserSettings(changed, options)
  return {
    uploadedKeys: res.success ? keys : [],
    skippedNoChange: false,
  }
}

export async function uploadUserSettingsInBackground(): Promise<void> {
  try {
    if (
      !getFeatureValueCachedMayBeStale('copilot_enable_settings_sync_push', false) ||
      !getIsInteractive() ||
      !isUsingOauthForSync()
    ) {
      return
    }
    const { uploadedKeys } = await syncLocalSettingsIncremental()
    if (uploadedKeys.length > 0) {
      logEvent('copilot_settings_sync_upload_success', {
        entryCount: uploadedKeys.length,
      })
    }
  } catch {
    logForDiagnosticsNoPII('error', 'settings_sync_unexpected_error')
  }
}

async function doDownloadUserSettings(options?: {
  baseUrl?: string
  httpClient?: AxiosInstance
  accessToken?: string
  fileMapOverride?: Record<string, string>
  forceGate?: boolean
}): Promise<boolean> {
  try {
    if (
      !options?.forceGate &&
      (!getFeatureValueCachedMayBeStale('copilot_strap_foyer', false) ||
        !isUsingOauthForSync())
    ) {
      return false
    }
    const fetched = await fetchUserSettings(options)
    if (!fetched.success || fetched.isEmpty || !fetched.data) {
      return false
    }
    const projectId = await getRepoRemoteHash()
    const count = await applyRemoteEntriesToLocal(
      fetched.data.content.entries,
      projectId,
      options?.fileMapOverride,
    )
    return count > 0
  } catch {
    return false
  }
}

export function downloadUserSettings(options?: {
  baseUrl?: string
  httpClient?: AxiosInstance
  accessToken?: string
  fileMapOverride?: Record<string, string>
  forceGate?: boolean
}): Promise<boolean> {
  if (!options && downloadPromise) {
    return downloadPromise
  }
  const p = doDownloadUserSettings(options)
  if (!options) {
    downloadPromise = p
  }
  return p
}

export function redownloadUserSettings(options?: {
  baseUrl?: string
  httpClient?: AxiosInstance
  accessToken?: string
  fileMapOverride?: Record<string, string>
  forceGate?: boolean
}): Promise<boolean> {
  const p = doDownloadUserSettings(options)
  downloadPromise = p
  return p
}
