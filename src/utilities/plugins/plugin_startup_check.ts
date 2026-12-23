/**
 * Startup plugin health diagnostics verifying physical `installPath` presence,
 * auto-repairing missing cached snapshots from marketplaces, checking outdated
 * versions, and reporting unsatisfied dependency warnings.
 */

import { existsSync } from 'fs'
import { getPluginErrorMessage } from '../../types/plugin.js'
import {
  getInstalledPluginsV2,
  recordInstalledPlugin,
  resolveInstalledPluginEntry,
} from './installed_plugins_manager.js'
import {
  cacheMarketplacePlugin,
  loadMarketplaceManifest,
} from './marketplace_manager.js'
import { checkAndAutoupdatePlugins } from './plugin_autoupdate.js'
import { findPluginManifestPath } from './plugin_directories.js'
import {
  formatPluginIdentifier,
  parsePluginIdentifier,
} from './plugin_identifier.js'
import {
  clearPluginCache,
  createPluginFromPath,
  loadAllPluginsCacheOnly,
} from './plugin_loader.js'
import { findOutdatedPlugins } from './plugin_versioning.js'
import { clearAllPluginCaches } from './refresh.js'

export interface PluginStartupCheckOptions {
  autoRepairMissing?: boolean
  autoUpdate?: boolean
}

export interface PluginStartupCheckResult {
  healthyCount: number
  missingInstallPaths: string[]
  outdated: Array<{
    pluginId: string
    currentVersion: string
    latestVersion: string
  }>
  dependencyWarnings: string[]
}

/**
 * Runs startup health checks across installed plugins, optionally repairing
 * missing cache directories (`autoRepairMissing`) and applying updates
 * (`autoUpdate`).
 */
export async function runPluginStartupChecks(
  opts?: PluginStartupCheckOptions,
): Promise<PluginStartupCheckResult> {
  if (opts?.autoUpdate) {
    await checkAndAutoupdatePlugins()
  }

  let installedData = getInstalledPluginsV2(true)
  const missingInstallPaths: string[] = []

  // 1. Check physical installPath existence and optionally auto-repair from marketplace
  for (const [pluginId, entries] of Object.entries(installedData.plugins)) {
    if (!entries || entries.length === 0) {
      continue
    }
    const activeEntry = resolveInstalledPluginEntry(pluginId) ?? entries[0]!
    const pathExists =
      Boolean(activeEntry.installPath) &&
      existsSync(activeEntry.installPath) &&
      findPluginManifestPath(activeEntry.installPath) !== null

    if (!pathExists) {
      let repaired = false
      if (opts?.autoRepairMissing) {
        const parsed = parsePluginIdentifier(pluginId)
        if (parsed.marketplace) {
          const mp = loadMarketplaceManifest(parsed.marketplace)
          const mpEntry = mp?.plugins.find(p => p.name === parsed.name)
          if (mpEntry) {
            try {
              const cached = await cacheMarketplacePlugin(
                parsed.marketplace,
                mpEntry,
              )
              recordInstalledPlugin(pluginId, {
                scope: activeEntry.scope,
                ...(activeEntry.projectPath
                  ? { projectPath: activeEntry.projectPath }
                  : {}),
                installPath: cached.installPath,
                version: cached.version,
                installedAt: activeEntry.installedAt,
                lastUpdated: new Date().toISOString(),
              })
              repaired = true
            } catch {
              repaired = false
            }
          }
        }
      }

      if (!repaired) {
        missingInstallPaths.push(activeEntry.installPath)
      }
    }
  }

  clearAllPluginCaches()
  clearPluginCache()
  installedData = getInstalledPluginsV2(true)

  // 2. Collect dependency warnings from both loadAllPluginsCacheOnly() and installed manifests
  const loaded = await loadAllPluginsCacheOnly()
  const dependencyWarnings: string[] = []
  const pluginsWithBrokenDeps = new Set<string>()
  const seenWarnings = new Set<string>()

  for (const err of loaded.errors) {
    if (err.type === 'dependency-unsatisfied') {
      pluginsWithBrokenDeps.add(err.source)
      const msg = `${err.source}: ${getPluginErrorMessage(err)}`
      if (!seenWarnings.has(msg)) {
        seenWarnings.add(msg)
        dependencyWarnings.push(msg)
      }
    }
  }

  const allInstalledIds = new Set(
    Object.entries(installedData.plugins)
      .filter(([, list]) => list && list.length > 0)
      .map(([id]) => id),
  )

  let validPhysicalCount = 0
  for (const [pluginId, entries] of Object.entries(installedData.plugins)) {
    if (!entries || entries.length === 0) {
      continue
    }
    const activeEntry = resolveInstalledPluginEntry(pluginId) ?? entries[0]!
    if (!activeEntry.installPath || !existsSync(activeEntry.installPath)) {
      continue
    }
    const parseErrors: import('../../types/plugin.js').PluginError[] = []
    const parsedId = parsePluginIdentifier(pluginId)
    const pluginObj = createPluginFromPath({
      pluginPath: activeEntry.installPath,
      sourceId: pluginId,
      repository: parsedId.marketplace ?? 'local',
      enabled: true,
      errors: parseErrors,
    })
    if (!pluginObj) {
      continue
    }

    // Check declared dependencies against installed set even if plugin is currently disabled
    for (const rawDep of pluginObj.manifest.dependencies ?? []) {
      const depParsed = parsePluginIdentifier(String(rawDep))
      const depId = depParsed.marketplace
        ? formatPluginIdentifier(depParsed.name, depParsed.marketplace)
        : parsedId.marketplace
          ? formatPluginIdentifier(depParsed.name, parsedId.marketplace)
          : depParsed.name
      if (!allInstalledIds.has(depId)) {
        pluginsWithBrokenDeps.add(pluginId)
        const warnMsg = `${pluginId}: Dependency "${depId}" is not installed`
        if (!seenWarnings.has(warnMsg)) {
          seenWarnings.add(warnMsg)
          dependencyWarnings.push(warnMsg)
        }
      }
    }

    if (!pluginsWithBrokenDeps.has(pluginId)) {
      validPhysicalCount++
    }
  }

  // 3. Collect outdated plugin versions
  const outdated = findOutdatedPlugins({ bypassSnapshot: true }).map(item => ({
    pluginId: item.pluginId,
    currentVersion: item.currentVersion,
    latestVersion: item.latestVersion,
  }))

  return {
    healthyCount: validPhysicalCount,
    missingInstallPaths,
    outdated,
    dependencyWarnings,
  }
}
