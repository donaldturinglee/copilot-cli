import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import { getClaudeConfigHomeDir } from '../../utilities/env_utils.js'
import { safeParseJson } from '../../utilities/json.js'
import { resetSettingsCache } from '../../utilities/settings/settings_cache.js'
import type { SettingsJson } from '../../utilities/settings/types.js'
import type { RemoteManagedSettingsCacheFile } from './types.js'

const CACHE_FILENAME = 'remote-settings.json'

let sessionCache: RemoteManagedSettingsCacheFile | null | undefined = undefined

export function getRemoteSettingsCachePath(): string {
  return join(getClaudeConfigHomeDir(), CACHE_FILENAME)
}

export function readDiskRemoteSettingsCache(): RemoteManagedSettingsCacheFile | null {
  try {
    const raw = readFileSync(getRemoteSettingsCachePath(), 'utf8')
    const parsed = safeParseJson(raw, false) as
      | Partial<RemoteManagedSettingsCacheFile>
      | null
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      typeof parsed.checksum !== 'string' ||
      !parsed.settings ||
      typeof parsed.settings !== 'object'
    ) {
      return null
    }
    return {
      checksum: parsed.checksum,
      etag: typeof parsed.etag === 'string' ? parsed.etag : undefined,
      settings: parsed.settings as SettingsJson,
      fetchedAt: typeof parsed.fetchedAt === 'number' ? parsed.fetchedAt : 0,
    }
  } catch {
    return null
  }
}

export function writeDiskRemoteSettingsCache(
  entry: RemoteManagedSettingsCacheFile,
): void {
  const path = getRemoteSettingsCachePath()
  try {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, JSON.stringify(entry, null, 2) + '\n', {
      encoding: 'utf8',
      mode: 0o600,
    })
  } catch {
    // Non-fatal cache write failure
  }
}

export function setRemoteManagedSettingsSessionCache(
  entry: RemoteManagedSettingsCacheFile | null,
): void {
  sessionCache = entry
  resetSettingsCache()
}

export function getRemoteManagedSettingsCacheEntry(): RemoteManagedSettingsCacheFile | null {
  if (sessionCache !== undefined) {
    return sessionCache
  }
  sessionCache = readDiskRemoteSettingsCache()
  return sessionCache
}

export function getRemoteManagedSettingsSyncFromCache(): Record<
  string,
  unknown
> | null {
  const entry = getRemoteManagedSettingsCacheEntry()
  if (!entry) return null
  return entry.settings as Record<string, unknown>
}

export function clearRemoteManagedSettingsCache(): void {
  sessionCache = null
  try {
    rmSync(getRemoteSettingsCachePath(), { force: true })
  } catch {
    // Ignore
  }
  resetSettingsCache()
}

export function _resetRemoteManagedSettingsCacheForTesting(): void {
  sessionCache = undefined
  resetSettingsCache()
}
