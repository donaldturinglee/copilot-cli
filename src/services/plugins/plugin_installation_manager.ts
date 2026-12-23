/**
 * Queue-based concurrent plugin & marketplace installation manager tracking
 * live `pending` -> `installing` -> `installed` | `failed` status transitions
 * in `AppState['plugins']['installationStatus']` and notifying subscribers.
 */

import { basename } from 'path'
import type { AppState } from '../../state/app_state_store.js'
import { getInitialSettings } from '../../utilities/settings/settings.js'
import {
  installPluginFromArchive,
  isZipArchiveSpec,
} from '../../utilities/plugins/headless_plugin_install.js'
import {
  addMarketplace,
  readKnownMarketplaces,
  updateMarketplaces,
} from '../../utilities/plugins/marketplace_manager.js'
import { parseMarketplaceInput } from '../../utilities/plugins/parse_marketplace_input.js'
import { parsePluginIdentifier } from '../../utilities/plugins/plugin_identifier.js'
import { findOutdatedPlugins } from '../../utilities/plugins/plugin_versioning.js'
import { refreshActivePlugins } from '../../utilities/plugins/refresh.js'
import type { MarketplaceSource } from '../../utilities/plugins/schemas.js'
import { PluginZipCache } from '../../utilities/plugins/zip_cache.js'
import {
  installPluginOp,
  resolveTargetPluginId,
  updatePluginOp,
  type MutablePluginScope,
} from './plugin_operations.js'

export type InstallationItemStatus =
  | 'pending'
  | 'installing'
  | 'installed'
  | 'failed'

export type MarketplaceInstallStatusItem = {
  name: string
  status: InstallationItemStatus
  error?: string
}

export type PluginInstallStatusItem = {
  id: string
  name: string
  status: InstallationItemStatus
  error?: string
}

export type PluginInstallationStatusSnapshot =
  AppState['plugins']['installationStatus']

export type PluginInstallationEvent = {
  kind: 'marketplace' | 'plugin'
  id: string
  name: string
  status: InstallationItemStatus
  error?: string
  snapshot: PluginInstallationStatusSnapshot
}

export type PluginInstallationListener = (
  event: PluginInstallationEvent,
) => void

export type SetAppStateFn = (updater: (prev: AppState) => AppState) => void

export interface PluginInstallationManagerOptions {
  setAppState?: SetAppStateFn
  concurrency?: number
  autoRefreshOnComplete?: boolean
}

function derivePreliminaryPluginIdentity(rawSpec: string): {
  id: string
  name: string
} {
  const trimmed = rawSpec.trim()
  if (isZipArchiveSpec(trimmed)) {
    const base = basename(trimmed).replace(/\.zip$/i, '') || 'archive-plugin'
    return { id: `${base}@archive`, name: base }
  }
  try {
    const resolved = resolveTargetPluginId(trimmed)
    return { id: resolved.pluginId, name: resolved.name }
  } catch {
    const parsed = parsePluginIdentifier(trimmed)
    return {
      id: parsed.marketplace
        ? `${parsed.name}@${parsed.marketplace}`
        : parsed.name,
      name: parsed.name,
    }
  }
}

function derivePreliminaryMarketplaceName(
  input: string | MarketplaceSource,
): string {
  if (typeof input === 'string') {
    const trimmed = input.trim()
    const known = readKnownMarketplaces()
    if (known[trimmed]) {
      return trimmed
    }
    return basename(trimmed).replace(/\.json$/i, '') || trimmed
  }
  switch (input.source) {
    case 'settings':
      return input.name
    case 'github':
      return input.repo
    case 'npm':
      return input.package
    case 'url':
    case 'git':
      return input.url
    case 'file':
    case 'directory':
      return basename(input.path) || input.path
    case 'hostPattern':
      return input.hostPattern
    case 'pathPattern':
      return input.pathPattern
  }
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
 * Coordinates queued background marketplace syncs, plugin installations, and
 * outdated plugin updates with bounded concurrency and live `AppState`
 * `installationStatus` updates.
 */
export class PluginInstallationManager {
  private setAppState: SetAppStateFn | undefined
  private readonly concurrency: number
  private readonly autoRefreshOnComplete: boolean
  private readonly listeners = new Set<PluginInstallationListener>()
  private readonly marketplaceEntries = new Map<
    string,
    MarketplaceInstallStatusItem
  >()
  private readonly pluginEntries = new Map<string, PluginInstallStatusItem>()
  private readonly queue: Array<() => void> = []
  private activeCount = 0

  constructor(options?: PluginInstallationManagerOptions) {
    this.setAppState = options?.setAppState
    this.concurrency = Math.max(1, options?.concurrency ?? 2)
    this.autoRefreshOnComplete = options?.autoRefreshOnComplete ?? true
  }

  /**
   * Attaches or replaces the `setAppState` callback used to mirror status snapshots.
   */
  setAppStateCallback(setAppState: SetAppStateFn | undefined): void {
    this.setAppState = setAppState
    this.pushSnapshotToAppState()
  }

  /**
   * Subscribes to status transition events (`pending` -> `installing` -> `installed` | `failed`).
   * Returns an unsubscribe function.
   */
  subscribe(listener: PluginInstallationListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /**
   * Alias for `subscribe` for event-style registration.
   */
  onStatusChange(listener: PluginInstallationListener): () => void {
    return this.subscribe(listener)
  }

  /**
   * Returns an immutable copy of current marketplace and plugin installation statuses.
   */
  getStatusSnapshot(): PluginInstallationStatusSnapshot {
    return {
      marketplaces: Array.from(this.marketplaceEntries.values()).map(item => ({
        ...item,
      })),
      plugins: Array.from(this.pluginEntries.values()).map(item => ({
        ...item,
      })),
    }
  }

  /**
   * Clears completed (`installed` or `failed`) items from the status tracker.
   */
  clearCompleted(): void {
    for (const [key, item] of this.marketplaceEntries.entries()) {
      if (item.status === 'installed' || item.status === 'failed') {
        this.marketplaceEntries.delete(key)
      }
    }
    for (const [key, item] of this.pluginEntries.entries()) {
      if (item.status === 'installed' || item.status === 'failed') {
        this.pluginEntries.delete(key)
      }
    }
    this.pushSnapshotToAppState()
  }

  /**
   * Enqueues and installs one or more plugins (marketplace specs or `.zip` paths/URLs),
   * tracking `pending` -> `installing` -> `installed` | `failed` for each item.
   */
  async installPlugins(
    specs: readonly string[],
    opts?: {
      scope?: MutablePluginScope
      archiveDestBaseDir?: string
      cache?: PluginZipCache
      fetchFn?: typeof fetch
    },
  ): Promise<{
    installed: Array<{ pluginId: string; version: string }>
    failed: Array<{ spec: string; error: string }>
  }> {
    const scope = opts?.scope ?? 'user'
    const sharedCache = opts?.cache ?? new PluginZipCache()
    const installed: Array<{ pluginId: string; version: string }> = []
    const failed: Array<{ spec: string; error: string }> = []

    const validSpecs = specs.map(s => s.trim()).filter(Boolean)
    const keyedSpecs = validSpecs.map((spec, idx) => {
      const prelim = derivePreliminaryPluginIdentity(spec)
      const taskKey = `${prelim.id}#${idx}`
      this.setPluginStatus(taskKey, {
        id: prelim.id,
        name: prelim.name,
        status: 'pending',
      })
      return { spec, taskKey, prelim }
    })

    await Promise.all(
      keyedSpecs.map(({ spec, taskKey, prelim }) =>
        this.runQueued(async () => {
          // Yield a microtask after setting 'installing' so UI/store observers see the live state
          this.setPluginStatus(taskKey, {
            id: prelim.id,
            name: prelim.name,
            status: 'installing',
          })
          await Promise.resolve()

          try {
            if (isZipArchiveSpec(spec)) {
              const res = await installPluginFromArchive(spec, {
                scope,
                archiveDestBaseDir: opts?.archiveDestBaseDir,
                cache: sharedCache,
                fetchFn: opts?.fetchFn,
              })
              const finalName = parsePluginIdentifier(res.pluginId).name
              installed.push({ pluginId: res.pluginId, version: res.version })
              this.setPluginStatus(taskKey, {
                id: res.pluginId,
                name: finalName,
                status: 'installed',
              })
            } else {
              const res = await installPluginOp(spec, scope)
              const finalName = parsePluginIdentifier(res.pluginId).name
              installed.push({ pluginId: res.pluginId, version: res.version })
              this.setPluginStatus(taskKey, {
                id: res.pluginId,
                name: finalName,
                status: 'installed',
              })
            }
          } catch (error) {
            const errMsg =
              error instanceof Error ? error.message : String(error)
            failed.push({ spec, error: errMsg })
            this.setPluginStatus(taskKey, {
              id: prelim.id,
              name: prelim.name,
              status: 'failed',
              error: errMsg,
            })
          }
        }),
      ),
    )

    if (installed.length > 0 && this.autoRefreshOnComplete && this.setAppState) {
      await refreshActivePlugins(this.setAppState)
    }

    return { installed, failed }
  }

  /**
   * Synchronizes (adds or updates) marketplaces concurrently through the queue,
   * tracking each marketplace's `pending` -> `installing` -> `installed` | `failed` state.
   */
  async syncMarketplaces(
    sourcesOrNames?: readonly (string | MarketplaceSource)[],
  ): Promise<{
    synced: string[]
    failed: Array<{ name: string; error: string }>
  }> {
    const known = readKnownMarketplaces()
    let targets: Array<string | MarketplaceSource>

    if (sourcesOrNames && sourcesOrNames.length > 0) {
      targets = [...sourcesOrNames]
    } else {
      targets = [...Object.keys(known)]
      const extra = getInitialSettings().extraKnownMarketplaces ?? {}
      for (const [mpName, cfg] of Object.entries(extra)) {
        if (!known[mpName] && cfg.source && typeof cfg.source === 'object') {
          targets.push(cfg.source as unknown as MarketplaceSource)
        }
      }
    }

    const synced: string[] = []
    const failed: Array<{ name: string; error: string }> = []

    const keyedTargets = targets.map((target, idx) => {
      const prelimName = derivePreliminaryMarketplaceName(target)
      const taskKey = `${prelimName}#${idx}`
      this.setMarketplaceStatus(taskKey, {
        name: prelimName,
        status: 'pending',
      })
      return { target, taskKey, prelimName }
    })

    await Promise.all(
      keyedTargets.map(({ target, taskKey, prelimName }) =>
        this.runQueued(async () => {
          this.setMarketplaceStatus(taskKey, {
            name: prelimName,
            status: 'installing',
          })
          await Promise.resolve()

          try {
            let finalName = prelimName
            if (typeof target === 'string') {
              const trimmed = target.trim()
              if (readKnownMarketplaces()[trimmed]) {
                await updateMarketplaces(trimmed)
                finalName = trimmed
              } else {
                const parsed = parseMarketplaceInput(trimmed)
                const added = await addMarketplace(parsed)
                finalName = added.name
              }
            } else {
              const added = await addMarketplace(target)
              finalName = added.name
            }
            synced.push(finalName)
            this.setMarketplaceStatus(taskKey, {
              name: finalName,
              status: 'installed',
            })
          } catch (error) {
            const errMsg =
              error instanceof Error ? error.message : String(error)
            failed.push({ name: prelimName, error: errMsg })
            this.setMarketplaceStatus(taskKey, {
              name: prelimName,
              status: 'failed',
              error: errMsg,
            })
          }
        }),
      ),
    )

    if (synced.length > 0 && this.autoRefreshOnComplete && this.setAppState) {
      await refreshActivePlugins(this.setAppState)
    }

    return { synced, failed }
  }

  /**
   * Queues and updates all currently outdated plugins (excluding `pinnedPlugins`).
   */
  async updateAllOutdated(opts?: {
    pinnedPlugins?: ReadonlySet<string>
  }): Promise<{
    updated: Array<{
      pluginId: string
      fromVersion: string
      toVersion: string
    }>
    failed: Array<{ pluginId: string; error: string }>
    skippedPinned: string[]
  }> {
    const outdated = findOutdatedPlugins({ bypassSnapshot: true })
    const pinned = opts?.pinnedPlugins
    const updated: Array<{
      pluginId: string
      fromVersion: string
      toVersion: string
    }> = []
    const failed: Array<{ pluginId: string; error: string }> = []
    const skippedPinned: string[] = []

    const eligible = outdated.filter(item => {
      if (pinned && (pinned.has(item.pluginId) || pinned.has(item.name))) {
        skippedPinned.push(item.pluginId)
        return false
      }
      return true
    })

    const keyed = eligible.map((item, idx) => {
      const taskKey = `update:${item.pluginId}#${idx}`
      this.setPluginStatus(taskKey, {
        id: item.pluginId,
        name: item.name,
        status: 'pending',
      })
      return { item, taskKey }
    })

    await Promise.all(
      keyed.map(({ item, taskKey }) =>
        this.runQueued(async () => {
          this.setPluginStatus(taskKey, {
            id: item.pluginId,
            name: item.name,
            status: 'installing',
          })
          await Promise.resolve()

          try {
            if (!item.satisfiesEngine) {
              throw new Error(
                `Plugin "${item.pluginId}" v${item.latestVersion} requires host engine "${item.engineConstraint ?? 'unknown'}".`,
              )
            }
            const res = await updatePluginOp(
              item.pluginId,
              toMutableScope(item.scope),
            )
            updated.push({
              pluginId: item.pluginId,
              fromVersion: item.currentVersion,
              toVersion: res.version,
            })
            this.setPluginStatus(taskKey, {
              id: item.pluginId,
              name: item.name,
              status: 'installed',
            })
          } catch (error) {
            const errMsg =
              error instanceof Error ? error.message : String(error)
            failed.push({ pluginId: item.pluginId, error: errMsg })
            this.setPluginStatus(taskKey, {
              id: item.pluginId,
              name: item.name,
              status: 'failed',
              error: errMsg,
            })
          }
        }),
      ),
    )

    if (updated.length > 0 && this.autoRefreshOnComplete && this.setAppState) {
      await refreshActivePlugins(this.setAppState)
    }

    return { updated, failed, skippedPinned }
  }

  private runQueued<T>(task: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolveTask, rejectTask) => {
      const execute = (): void => {
        this.activeCount++
        void task()
          .then(resolveTask, rejectTask)
          .finally(() => {
            this.activeCount--
            const next = this.queue.shift()
            if (next) {
              next()
            }
          })
      }

      if (this.activeCount < this.concurrency) {
        execute()
      } else {
        this.queue.push(execute)
      }
    })
  }

  private setMarketplaceStatus(
    taskKey: string,
    item: MarketplaceInstallStatusItem,
  ): void {
    this.marketplaceEntries.set(taskKey, item)
    const snapshot = this.pushSnapshotToAppState()
    this.emit({
      kind: 'marketplace',
      id: item.name,
      name: item.name,
      status: item.status,
      ...(item.error ? { error: item.error } : {}),
      snapshot,
    })
  }

  private setPluginStatus(taskKey: string, item: PluginInstallStatusItem): void {
    this.pluginEntries.set(taskKey, item)
    const snapshot = this.pushSnapshotToAppState()
    this.emit({
      kind: 'plugin',
      id: item.id,
      name: item.name,
      status: item.status,
      ...(item.error ? { error: item.error } : {}),
      snapshot,
    })
  }

  private pushSnapshotToAppState(): PluginInstallationStatusSnapshot {
    const snapshot = this.getStatusSnapshot()
    this.setAppState?.(prev => ({
      ...prev,
      plugins: {
        ...prev.plugins,
        installationStatus: snapshot,
      },
    }))
    return snapshot
  }

  private emit(event: PluginInstallationEvent): void {
    for (const listener of this.listeners) {
      listener(event)
    }
  }
}

let defaultManagerInstance: PluginInstallationManager | null = null

/**
 * Returns the shared `PluginInstallationManager` instance, binding `setAppState`
 * when supplied.
 */
export function getDefaultPluginInstallationManager(
  setAppState?: SetAppStateFn,
): PluginInstallationManager {
  if (!defaultManagerInstance) {
    defaultManagerInstance = new PluginInstallationManager({ setAppState })
  } else if (setAppState) {
    defaultManagerInstance.setAppStateCallback(setAppState)
  }
  return defaultManagerInstance
}
