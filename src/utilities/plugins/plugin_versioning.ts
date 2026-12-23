/**
 * SemVer normalization, version comparison, host engine constraint checking,
 * and outdated plugin detection comparing `installed_plugins.json` against
 * registered marketplaces.
 */

import { existsSync, readFileSync } from 'fs'
import { resolve } from 'path'
import * as semver from 'semver'
import { getMacroVersion } from '../../constants/version.js'
import {
  getInstalledPluginsV2,
  resolveInstalledPluginEntry,
} from './installed_plugins_manager.js'
import {
  clearMarketplaceCache,
  listAllMarketplaces,
} from './marketplace_manager.js'
import {
  findPluginManifestPath,
  resolvePathWithinPlugin,
} from './plugin_directories.js'
import { parsePluginIdentifier } from './plugin_identifier.js'
import type {
  KnownMarketplaceRecord,
  PersistablePluginScope,
  PluginMarketplaceEntry,
  PluginMarketplaceManifest,
} from './schemas.js'

export interface OutdatedPluginInfo {
  pluginId: string
  name: string
  marketplace: string
  installedVersion: string
  currentVersion: string
  latestVersion: string
  scope: PersistablePluginScope
  installPath: string
  projectPath?: string
  satisfiesEngine: boolean
  engineConstraint?: string
}

/**
 * Normalizes a raw version string (`"v1.2.3"`, `"1.2"`, `"1.0.0-beta.1"`) into
 * canonical SemVer (`"1.2.3"`, `"1.2.0"`, `"1.0.0-beta.1"`), or `null` if
 * `rawVersion` cannot be parsed or coerced into valid SemVer.
 */
export function normalizePluginVersion(
  rawVersion: string | undefined | null,
): string | null {
  if (typeof rawVersion !== 'string') {
    return null
  }
  const trimmed = rawVersion.trim()
  if (!trimmed) {
    return null
  }

  const cleaned = semver.clean(trimmed, { loose: true })
  if (cleaned && semver.valid(cleaned)) {
    return cleaned
  }

  const parsed = semver.parse(trimmed, { loose: true })
  if (parsed) {
    return parsed.version
  }

  // Only coerce shorthand numeric versions like "1.2", "v2", "v1.4" — reject non-version identifiers like git SHAs or words
  if (/^[vV=]?\d+(\.\d+){0,2}$/.test(trimmed)) {
    const coerced = semver.coerce(trimmed)
    return coerced ? coerced.version : null
  }

  return null
}

/**
 * Returns true if `candidateVersion` is strictly newer than `installedVersion`
 * under normalized SemVer rules (or if `installedVersion` is unversioned while
 * `candidateVersion` is valid SemVer).
 */
export function isNewerPluginVersion(
  installedVersion: string,
  candidateVersion: string,
): boolean {
  const candidateNorm = normalizePluginVersion(candidateVersion)
  if (!candidateNorm) {
    return false
  }
  const installedNorm = normalizePluginVersion(installedVersion)
  if (!installedNorm) {
    return true
  }
  return semver.gt(candidateNorm, installedNorm)
}

/**
 * Returns true when `hostVersion` satisfies an optional SemVer range
 * `engineConstraint` (e.g. `">=0.1.0"`, `"^1.0.0"`). Undefined/empty constraints
 * always return `true`.
 */
export function satisfiesHostEngineConstraint(
  engineConstraint: string | undefined,
  hostVersion: string,
): boolean {
  if (!engineConstraint || !engineConstraint.trim()) {
    return true
  }
  const hostNorm = normalizePluginVersion(hostVersion)
  if (!hostNorm) {
    return false
  }
  const validRange = semver.validRange(engineConstraint.trim(), { loose: true })
  if (!validRange) {
    return false
  }
  return semver.satisfies(hostNorm, validRange, {
    includePrerelease: true,
    loose: true,
  })
}

function extractEngineConstraintFromRaw(raw: unknown): string | undefined {
  if (!raw || typeof raw !== 'object') {
    return undefined
  }
  const obj = raw as Record<string, unknown>
  if (obj.engines && typeof obj.engines === 'object') {
    const engines = obj.engines as Record<string, unknown>
    const candidate = engines.copilot ?? engines['copilot-cli'] ?? engines.cli
    if (typeof candidate === 'string' && candidate.trim()) {
      return candidate.trim()
    }
  }
  if (obj.settings && typeof obj.settings === 'object') {
    const settings = obj.settings as Record<string, unknown>
    if (
      typeof settings.copilotEngine === 'string' &&
      settings.copilotEngine.trim()
    ) {
      return settings.copilotEngine.trim()
    }
  }
  return undefined
}

function resolveCandidateVersionAndEngine(
  mpRecord: KnownMarketplaceRecord,
  mpManifest: PluginMarketplaceManifest,
  entry: PluginMarketplaceEntry,
): { latestVersion: string | null; engineConstraint?: string } {
  let latestVersion: string | null = entry.version ?? null
  let engineConstraint = extractEngineConstraintFromRaw(entry)

  if (typeof entry.source === 'string') {
    const baseRoot = resolve(
      mpRecord.installLocation,
      mpManifest.metadata?.pluginRoot ?? '.',
    )
    const localPluginDir = resolvePathWithinPlugin(baseRoot, entry.source)
    if (localPluginDir && existsSync(localPluginDir)) {
      const diskManifestPath = findPluginManifestPath(localPluginDir)
      if (diskManifestPath) {
        try {
          const rawDisk: unknown = JSON.parse(
            readFileSync(diskManifestPath, 'utf8'),
          )
          if (rawDisk && typeof rawDisk === 'object') {
            const diskVersion = (rawDisk as { version?: unknown }).version
            if (typeof diskVersion === 'string' && diskVersion.trim()) {
              if (
                !latestVersion ||
                isNewerPluginVersion(latestVersion, diskVersion)
              ) {
                latestVersion = diskVersion.trim()
              }
            }
            engineConstraint =
              extractEngineConstraintFromRaw(rawDisk) ?? engineConstraint
          }
        } catch {
          // Keep marketplace entry version
        }
      }
    }
  }

  return { latestVersion, engineConstraint }
}

/**
 * Compares installed plugins in `getInstalledPluginsV2()` against available
 * versions in `listAllMarketplaces()` and returns all plugins with newer
 * versions available.
 */
export function findOutdatedPlugins(opts?: {
  bypassSnapshot?: boolean
  hostVersion?: string
}): OutdatedPluginInfo[] {
  clearMarketplaceCache()
  const installedData = getInstalledPluginsV2(opts?.bypassSnapshot ?? true)
  const marketplaces = listAllMarketplaces()
  const marketplaceByName = new Map(
    marketplaces.map(mp => [mp.name, mp] as const),
  )
  const effectiveHostVersion = opts?.hostVersion ?? getMacroVersion()

  const outdated: OutdatedPluginInfo[] = []

  for (const [pluginId, entries] of Object.entries(installedData.plugins)) {
    if (!entries || entries.length === 0) {
      continue
    }
    const parsed = parsePluginIdentifier(pluginId)
    if (!parsed.marketplace) {
      continue
    }
    const mp = marketplaceByName.get(parsed.marketplace)
    if (!mp?.manifest) {
      continue
    }
    const mpEntry = mp.manifest.plugins.find(p => p.name === parsed.name)
    if (!mpEntry) {
      continue
    }

    const { latestVersion, engineConstraint } =
      resolveCandidateVersionAndEngine(mp.record, mp.manifest, mpEntry)
    if (!latestVersion) {
      continue
    }

    const activeEntry =
      resolveInstalledPluginEntry(pluginId) ?? entries[0]!
    const currentVersion = activeEntry.version ?? '0.0.0'

    if (isNewerPluginVersion(currentVersion, latestVersion)) {
      const normLatest = normalizePluginVersion(latestVersion) ?? latestVersion
      const satisfiesEngine = satisfiesHostEngineConstraint(
        engineConstraint,
        effectiveHostVersion,
      )
      outdated.push({
        pluginId,
        name: parsed.name,
        marketplace: parsed.marketplace,
        installedVersion: currentVersion,
        currentVersion,
        latestVersion: normLatest,
        scope: activeEntry.scope,
        installPath: activeEntry.installPath,
        ...(activeEntry.projectPath
          ? { projectPath: activeEntry.projectPath }
          : {}),
        satisfiesEngine,
        ...(engineConstraint ? { engineConstraint } : {}),
      })
    }
  }

  return outdated
}
