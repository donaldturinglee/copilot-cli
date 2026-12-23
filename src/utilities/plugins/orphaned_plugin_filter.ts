/**
 * Identifies and cleans up orphaned plugin snapshot cache directories and
 * unreferenced plugin `data/` directories not referenced by any scope in
 * `installed_plugins_manager`.
 */

import { existsSync, readdirSync, rmdirSync, rmSync, statSync } from 'fs'
import { dirname, join, resolve, sep } from 'path'
import { getInstalledPluginsV2 } from './installed_plugins_manager.js'
import {
  findPluginManifestPath,
  getPluginCacheRoot,
  getPluginsDirectory,
} from './plugin_directories.js'
import { sanitizePluginId } from './plugin_identifier.js'

const RESERVED_TOP_LEVEL_DIRS = new Set(['zips', 'marketplaces', 'data'])

export interface OrphanedPluginScanOptions {
  cacheBaseDir?: string
}

export interface CleanOrphanedPluginsOptions {
  cacheBaseDir?: string
  dryRun?: boolean
}

export interface CleanOrphanedPluginsResult {
  removedPaths: string[]
  freedBytes: number
}

function normalizeForCompare(targetPath: string): string {
  const resolved = resolve(targetPath)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function isAncestorOfAny(
  candidateNorm: string,
  referencedPaths: ReadonlySet<string>,
): boolean {
  const prefix = candidateNorm.endsWith(sep)
    ? candidateNorm
    : `${candidateNorm}${sep}`
  for (const refPath of referencedPaths) {
    if (refPath.startsWith(prefix)) {
      return true
    }
  }
  return false
}

function isInsideAnyReferenced(
  candidateNorm: string,
  referencedPaths: ReadonlySet<string>,
): boolean {
  if (referencedPaths.has(candidateNorm)) {
    return true
  }
  for (const refPath of referencedPaths) {
    const prefix = refPath.endsWith(sep) ? refPath : `${refPath}${sep}`
    if (candidateNorm.startsWith(prefix)) {
      return true
    }
  }
  return false
}

function computeDirectorySizeBytes(dirPath: string): number {
  if (!existsSync(dirPath)) {
    return 0
  }
  let total = 0
  try {
    for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
      const fullPath = join(dirPath, entry.name)
      if (entry.isDirectory()) {
        total += computeDirectorySizeBytes(fullPath)
      } else if (entry.isFile()) {
        try {
          total += statSync(fullPath).size
        } catch {
          // Ignore unreadable file
        }
      }
    }
  } catch {
    // Ignore unreadable directory
  }
  return total
}

function resolveScanRoots(cacheBaseDir?: string): {
  snapshotRoot: string | null
  dataRoot: string | null
} {
  if (!cacheBaseDir) {
    return {
      snapshotRoot: getPluginCacheRoot(),
      dataRoot: join(getPluginsDirectory(), 'data'),
    }
  }

  const resolvedBase = resolve(cacheBaseDir)
  const hasPluginsLayout =
    existsSync(join(resolvedBase, 'installed_plugins.json')) ||
    existsSync(join(resolvedBase, 'cache')) ||
    existsSync(join(resolvedBase, 'data'))

  if (hasPluginsLayout) {
    return {
      snapshotRoot: existsSync(join(resolvedBase, 'cache'))
        ? join(resolvedBase, 'cache')
        : null,
      dataRoot: existsSync(join(resolvedBase, 'data'))
        ? join(resolvedBase, 'data')
        : null,
    }
  }

  return {
    snapshotRoot: resolvedBase,
    dataRoot: null,
  }
}

function collectOrphanSnapshotDirs(
  currentDir: string,
  depth: number,
  referencedPaths: ReadonlySet<string>,
): string[] {
  if (!existsSync(currentDir)) {
    return []
  }

  let subdirs: string[] = []
  try {
    subdirs = readdirSync(currentDir, { withFileTypes: true })
      .filter(entry => entry.isDirectory())
      .filter(
        entry => !(depth === 1 && RESERVED_TOP_LEVEL_DIRS.has(entry.name)),
      )
      .map(entry => join(currentDir, entry.name))
  } catch {
    return []
  }

  const orphans: string[] = []
  for (const childPath of subdirs) {
    const normChild = normalizeForCompare(childPath)
    if (isInsideAnyReferenced(normChild, referencedPaths)) {
      continue
    }
    if (isAncestorOfAny(normChild, referencedPaths)) {
      orphans.push(
        ...collectOrphanSnapshotDirs(childPath, depth + 1, referencedPaths),
      )
      continue
    }

    const hasOrphanMarker = existsSync(join(childPath, '.orphaned_at'))
    const hasPluginManifest = findPluginManifestPath(childPath) !== null
    let childSubdirCount = 0
    try {
      childSubdirCount = readdirSync(childPath, {
        withFileTypes: true,
      }).filter(e => e.isDirectory()).length
    } catch {
      childSubdirCount = 0
    }

    if (
      hasOrphanMarker ||
      hasPluginManifest ||
      depth >= 3 ||
      childSubdirCount === 0
    ) {
      orphans.push(resolve(childPath))
    } else {
      const nested = collectOrphanSnapshotDirs(
        childPath,
        depth + 1,
        referencedPaths,
      )
      if (nested.length > 0) {
        orphans.push(...nested)
      } else {
        orphans.push(resolve(childPath))
      }
    }
  }

  return orphans
}

function pruneEmptyParentsUpTo(removedDir: string, rootBoundary: string): void {
  const normRoot = normalizeForCompare(rootBoundary)
  let current = dirname(resolve(removedDir))
  while (normalizeForCompare(current) !== normRoot) {
    const normCurrent = normalizeForCompare(current)
    const rootPrefix = normRoot.endsWith(sep) ? normRoot : `${normRoot}${sep}`
    if (!normCurrent.startsWith(rootPrefix)) {
      break
    }
    try {
      const remaining = readdirSync(current)
      if (remaining.length > 0) {
        break
      }
      rmdirSync(current)
      current = dirname(current)
    } catch {
      break
    }
  }
}

/**
 * Finds cached plugin version directories and `data/` directories that are no
 * longer referenced by any installation scope in `installed_plugins.json`.
 */
export async function findOrphanedPluginDirectories(
  opts?: OrphanedPluginScanOptions,
): Promise<string[]> {
  const installed = getInstalledPluginsV2(true)
  const referencedInstallPaths = new Set<string>()
  const referencedSanitizedIds = new Set<string>()

  for (const [pluginId, entries] of Object.entries(installed.plugins)) {
    if (!entries || entries.length === 0) {
      continue
    }
    referencedSanitizedIds.add(sanitizePluginId(pluginId))
    for (const entry of entries) {
      if (entry.installPath) {
        referencedInstallPaths.add(normalizeForCompare(entry.installPath))
      }
    }
  }

  const { snapshotRoot, dataRoot } = resolveScanRoots(opts?.cacheBaseDir)
  const orphans: string[] = []

  if (snapshotRoot && existsSync(snapshotRoot)) {
    orphans.push(
      ...collectOrphanSnapshotDirs(snapshotRoot, 1, referencedInstallPaths),
    )
  }

  if (dataRoot && existsSync(dataRoot)) {
    try {
      for (const entry of readdirSync(dataRoot, { withFileTypes: true })) {
        if (!entry.isDirectory()) {
          continue
        }
        if (!referencedSanitizedIds.has(entry.name)) {
          orphans.push(resolve(join(dataRoot, entry.name)))
        }
      }
    } catch {
      // Ignore unreadable data dir
    }
  }

  orphans.sort()
  return orphans
}

/**
 * Removes orphaned plugin snapshot and data directories (or computes freed
 * bytes without deleting when `dryRun` is `true`).
 */
export async function cleanOrphanedPluginDirectories(
  opts?: CleanOrphanedPluginsOptions,
): Promise<CleanOrphanedPluginsResult> {
  const orphanPaths = await findOrphanedPluginDirectories({
    cacheBaseDir: opts?.cacheBaseDir,
  })
  const { snapshotRoot } = resolveScanRoots(opts?.cacheBaseDir)

  const removedPaths: string[] = []
  let freedBytes = 0

  for (const orphanPath of orphanPaths) {
    if (!existsSync(orphanPath)) {
      continue
    }
    const dirBytes = computeDirectorySizeBytes(orphanPath)
    if (!opts?.dryRun) {
      rmSync(orphanPath, { recursive: true, force: true })
      if (snapshotRoot) {
        pruneEmptyParentsUpTo(orphanPath, snapshotRoot)
      }
    }
    removedPaths.push(orphanPath)
    freedBytes += dirBytes
  }

  return { removedPaths, freedBytes }
}
