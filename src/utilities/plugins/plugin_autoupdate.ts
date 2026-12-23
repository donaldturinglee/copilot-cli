/**
 * Automated plugin update checker and updater supporting marketplace refresh,
 * dry-run previews, pinned plugin exclusions, and enterprise policy guards.
 */

import {
  updatePluginOp,
  type MutablePluginScope,
} from '../../services/plugins/plugin_operations.js'
import { getInstalledPluginsV2 } from './installed_plugins_manager.js'
import {
  clearMarketplaceCache,
  readKnownMarketplaces,
  updateMarketplaces,
} from './marketplace_manager.js'
import {
  isPluginBlockedByPolicy,
  isPluginManaged,
} from './plugin_policy.js'
import { findOutdatedPlugins } from './plugin_versioning.js'

export interface PluginAutoupdateOptions {
  refreshMarketplaces?: boolean
  dryRun?: boolean
  pinnedPlugins?: ReadonlySet<string>
}

export interface PluginAutoupdateResult {
  checked: number
  updated: Array<{ pluginId: string; fromVersion: string; toVersion: string }>
  skippedPinned: string[]
  errors: Array<{ pluginId: string; error: string }>
}

function toMutableScope(
  scope: 'managed' | 'user' | 'project' | 'local',
): MutablePluginScope {
  if (scope === 'project' || scope === 'local') {
    return scope
  }
  return 'user'
}

/**
 * Checks all installed plugins against configured marketplaces and updates
 * outdated plugins (respecting `pinnedPlugins`, `dryRun`, host engine
 * constraints, and enterprise policies).
 */
export async function checkAndAutoupdatePlugins(
  opts?: PluginAutoupdateOptions,
): Promise<PluginAutoupdateResult> {
  if (opts?.refreshMarketplaces) {
    const known = readKnownMarketplaces()
    for (const [mpName, record] of Object.entries(known)) {
      if (record.autoUpdate === false) {
        continue
      }
      try {
        await updateMarketplaces(mpName)
      } catch {
        // Continue checking cached manifests if an upstream refresh fails
      }
    }
  }

  clearMarketplaceCache()
  const installed = getInstalledPluginsV2(true)
  const checked = Object.values(installed.plugins).filter(
    entries => entries && entries.length > 0,
  ).length

  const outdatedList = findOutdatedPlugins({ bypassSnapshot: true })
  const pinned = opts?.pinnedPlugins

  const updated: Array<{
    pluginId: string
    fromVersion: string
    toVersion: string
  }> = []
  const skippedPinned: string[] = []
  const errors: Array<{ pluginId: string; error: string }> = []

  for (const item of outdatedList) {
    if (pinned && (pinned.has(item.pluginId) || pinned.has(item.name))) {
      skippedPinned.push(item.pluginId)
      continue
    }

    if (isPluginBlockedByPolicy(item.pluginId)) {
      errors.push({
        pluginId: item.pluginId,
        error: `Plugin "${item.pluginId}" is blocked by enterprise policy.`,
      })
      continue
    }

    if (item.scope === 'managed' || isPluginManaged(item.pluginId)) {
      // Allow updates unless policy explicitly blocks; if scope is 'managed', fall back to 'user' snapshot update
    }

    if (!item.satisfiesEngine) {
      errors.push({
        pluginId: item.pluginId,
        error: `Plugin "${item.pluginId}" v${item.latestVersion} requires host engine "${item.engineConstraint ?? 'unknown'}".`,
      })
      continue
    }

    if (opts?.dryRun) {
      updated.push({
        pluginId: item.pluginId,
        fromVersion: item.currentVersion,
        toVersion: item.latestVersion,
      })
      continue
    }

    try {
      const targetScope = toMutableScope(item.scope)
      const res = await updatePluginOp(item.pluginId, targetScope)
      updated.push({
        pluginId: item.pluginId,
        fromVersion: item.currentVersion,
        toVersion: res.version,
      })
    } catch (error) {
      errors.push({
        pluginId: item.pluginId,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }

  return {
    checked,
    updated,
    skippedPinned,
    errors,
  }
}
