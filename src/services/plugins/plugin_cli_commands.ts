/**
 * High-level programmatic CLI operations for listing outdated plugins,
 * auto-updating plugins, installing `.zip` plugin archives, and cleaning
 * orphaned plugin cache directories.
 */

import {
  installPluginFromArchive,
  type InstallArchivePluginOptions,
  type InstallArchivePluginResult,
} from '../../utilities/plugins/headless_plugin_install.js'
import { updateMarketplaces } from '../../utilities/plugins/marketplace_manager.js'
import {
  cleanOrphanedPluginDirectories,
  type CleanOrphanedPluginsOptions,
  type CleanOrphanedPluginsResult,
} from '../../utilities/plugins/orphaned_plugin_filter.js'
import {
  checkAndAutoupdatePlugins,
  type PluginAutoupdateOptions,
  type PluginAutoupdateResult,
} from '../../utilities/plugins/plugin_autoupdate.js'
import {
  findOutdatedPlugins,
  type OutdatedPluginInfo,
} from '../../utilities/plugins/plugin_versioning.js'

/**
 * Lists installed plugins that have newer versions available in configured
 * marketplaces (optionally refreshing marketplaces upstream first).
 */
export async function listOutdatedPluginsCli(opts?: {
  refreshMarketplaces?: boolean
  hostVersion?: string
}): Promise<OutdatedPluginInfo[]> {
  if (opts?.refreshMarketplaces) {
    await updateMarketplaces()
  }
  return findOutdatedPlugins({
    bypassSnapshot: true,
    hostVersion: opts?.hostVersion,
  })
}

/**
 * Checks and auto-updates outdated plugins from configured marketplaces.
 */
export async function autoupdatePluginsCli(
  opts?: PluginAutoupdateOptions,
): Promise<PluginAutoupdateResult> {
  return checkAndAutoupdatePlugins(opts)
}

/**
 * Installs and enables a plugin directly from a local `.zip` file path or
 * `http(s)://` `.zip` URL.
 */
export async function installPluginArchiveCli(
  zipPathOrUrl: string,
  opts?: InstallArchivePluginOptions,
): Promise<InstallArchivePluginResult> {
  return installPluginFromArchive(zipPathOrUrl, opts)
}

/**
 * Cleans up (or previews with `dryRun: true`) orphaned plugin cache snapshots
 * and unreferenced plugin data directories.
 */
export async function cleanOrphanedPluginsCli(
  opts?: CleanOrphanedPluginsOptions,
): Promise<CleanOrphanedPluginsResult> {
  return cleanOrphanedPluginDirectories(opts)
}
