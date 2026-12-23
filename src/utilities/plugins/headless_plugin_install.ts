/**
 * Non-interactive headless batch plugin installation supporting both
 * `name[@marketplace]` specs and direct `.zip` file/URL plugin archives.
 */

import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from 'fs'
import { tmpdir } from 'os'
import { dirname, join, resolve } from 'path'
import {
  installPluginOp,
  type MutablePluginScope,
} from '../../services/plugins/plugin_operations.js'
import type { SettingSource } from '../../types/forward.js'
import { getCwd } from '../cwd.js'
import {
  getSettingsForSource,
  updateSettingsForSource,
} from '../settings/settings.js'
import { recordInstalledPlugin } from './installed_plugins_manager.js'
import {
  findPluginManifestPath,
  getVersionedPluginCachePath,
} from './plugin_directories.js'
import { formatPluginIdentifier } from './plugin_identifier.js'
import { isPluginBlockedByPolicy } from './plugin_policy.js'
import { clearAllPluginCaches } from './refresh.js'
import { PluginManifestSchema } from './schemas.js'
import { validateManifest } from './validate_plugin.js'
import { PluginZipCache } from './zip_cache.js'
import { fetchAndExtractPluginArchive } from './zip_cache_adapters.js'

const ARCHIVE_MARKETPLACE_NAMESPACE = 'archive'

export interface InstallArchivePluginOptions {
  scope?: MutablePluginScope
  archiveDestBaseDir?: string
  expectedSha256?: string
  cache?: PluginZipCache
  fetchFn?: typeof fetch
}

export interface InstallArchivePluginResult {
  pluginId: string
  version: string
  installPath: string
  sha256: string
  fromCache: boolean
}

export interface HeadlessPluginInstallOptions {
  scope?: 'user' | 'project' | 'local'
  continueOnError?: boolean
  archiveDestBaseDir?: string
  cache?: PluginZipCache
  fetchFn?: typeof fetch
}

export interface HeadlessPluginInstallResult {
  installed: Array<{ pluginId: string; version: string }>
  failed: Array<{ spec: string; error: string }>
}

function toSettingSource(scope: MutablePluginScope): SettingSource {
  switch (scope) {
    case 'project':
      return 'projectSettings'
    case 'local':
      return 'localSettings'
    case 'user':
    default:
      return 'userSettings'
  }
}

/**
 * Returns true if `spec` points to a `.zip` archive file path or HTTP(S)/file URL.
 */
export function isZipArchiveSpec(spec: string): boolean {
  const trimmed = spec.trim()
  if (!trimmed) {
    return false
  }
  if (/^https?:\/\//i.test(trimmed) || trimmed.startsWith('file://')) {
    try {
      const parsedUrl = new URL(trimmed)
      return parsedUrl.pathname.toLowerCase().endsWith('.zip')
    } catch {
      return trimmed.toLowerCase().endsWith('.zip')
    }
  }
  return trimmed.toLowerCase().endsWith('.zip')
}

/**
 * Fetches/reads a `.zip` plugin archive, validates its `plugin.json` manifest,
 * installs it into a versioned snapshot directory, records it in
 * `installed_plugins.json`, and enables it in settings.
 */
export async function installPluginFromArchive(
  zipPathOrUrl: string,
  opts?: InstallArchivePluginOptions,
): Promise<InstallArchivePluginResult> {
  const scope: MutablePluginScope = opts?.scope ?? 'user'
  const cache = opts?.cache ?? new PluginZipCache()
  const stagingRoot = mkdtempSync(join(tmpdir(), 'copilot-plugin-archive-'))

  try {
    const extracted = await fetchAndExtractPluginArchive(
      zipPathOrUrl,
      join(stagingRoot, 'extracted'),
      {
        cache,
        expectedSha256: opts?.expectedSha256,
        fetchFn: opts?.fetchFn,
      },
    )

    const validation = validateManifest(extracted.installPath)
    if (!validation.valid || validation.kind !== 'plugin') {
      const details =
        validation.errors.length > 0
          ? validation.errors.join('; ')
          : `Expected a valid plugin manifest, got "${validation.kind}"`
      throw new Error(
        `Invalid plugin archive "${zipPathOrUrl}": ${details}`,
      )
    }

    const manifestPath = findPluginManifestPath(extracted.installPath)
    if (!manifestPath) {
      throw new Error(
        `Plugin archive "${zipPathOrUrl}" does not contain a plugin.json manifest`,
      )
    }
    const manifest = PluginManifestSchema().parse(
      JSON.parse(readFileSync(manifestPath, 'utf8')),
    )
    const pluginName = manifest.name
    const version = manifest.version ?? '0.0.0'
    const pluginId = formatPluginIdentifier(
      pluginName,
      ARCHIVE_MARKETPLACE_NAMESPACE,
    )

    if (isPluginBlockedByPolicy(pluginId)) {
      throw new Error(`Plugin "${pluginId}" is blocked by enterprise policy.`)
    }

    const safeName = pluginName.replace(/[^a-zA-Z0-9._-]/g, '_')
    const safeVersion = version.replace(/[^a-zA-Z0-9._-]/g, '_')
    const finalInstallPath = opts?.archiveDestBaseDir
      ? join(resolve(opts.archiveDestBaseDir), safeName, safeVersion)
      : getVersionedPluginCachePath(
          ARCHIVE_MARKETPLACE_NAMESPACE,
          pluginName,
          version,
        )

    rmSync(finalInstallPath, { recursive: true, force: true })
    mkdirSync(dirname(finalInstallPath), { recursive: true, mode: 0o700 })
    cpSync(extracted.installPath, finalInstallPath, { recursive: true })

    const projectPath =
      scope === 'project' || scope === 'local' ? getCwd() : undefined
    recordInstalledPlugin(pluginId, {
      scope,
      ...(projectPath ? { projectPath } : {}),
      installPath: finalInstallPath,
      version,
      installedAt: new Date().toISOString(),
    })

    const settingSource = toSettingSource(scope)
    const prevEnabled = getSettingsForSource(settingSource)?.enabledPlugins ?? {}
    updateSettingsForSource(settingSource, {
      enabledPlugins: {
        ...prevEnabled,
        [pluginId]: true,
      },
    })

    clearAllPluginCaches()

    return {
      pluginId,
      version,
      installPath: finalInstallPath,
      sha256: extracted.sha256,
      fromCache: extracted.fromCache,
    }
  } finally {
    rmSync(stagingRoot, { recursive: true, force: true })
  }
}

/**
 * Installs a batch of plugin specifications headlessly (`name[@marketplace]`
 * via `installPluginOp` and `.zip` paths/URLs via `installPluginFromArchive`).
 */
export async function installPluginsHeadless(
  specs: readonly string[],
  opts?: HeadlessPluginInstallOptions,
): Promise<HeadlessPluginInstallResult> {
  const scope: MutablePluginScope = opts?.scope ?? 'user'
  const continueOnError = opts?.continueOnError ?? true
  const sharedCache = opts?.cache ?? new PluginZipCache()

  const installed: Array<{ pluginId: string; version: string }> = []
  const failed: Array<{ spec: string; error: string }> = []

  for (const rawSpec of specs) {
    const spec = rawSpec.trim()
    if (!spec) {
      continue
    }

    try {
      if (isZipArchiveSpec(spec)) {
        const archiveRes = await installPluginFromArchive(spec, {
          scope,
          archiveDestBaseDir: opts?.archiveDestBaseDir,
          cache: sharedCache,
          fetchFn: opts?.fetchFn,
        })
        installed.push({
          pluginId: archiveRes.pluginId,
          version: archiveRes.version,
        })
      } else {
        const mpRes = await installPluginOp(spec, scope)
        installed.push({
          pluginId: mpRes.pluginId,
          version: mpRes.version,
        })
      }
    } catch (error) {
      failed.push({
        spec: rawSpec,
        error: error instanceof Error ? error.message : String(error),
      })
      if (!continueOnError) {
        break
      }
    }
  }

  return { installed, failed }
}
