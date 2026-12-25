import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import React from 'react'
import { PassThrough } from 'stream'
import {
  resetStateForTests,
  setCwdState,
  setInlinePlugins,
  setOriginalCwd,
  setProjectRoot,
} from '../../src/bootstrap/state.js'
import { PluginSettings } from '../../src/commands/plugin/plugin_settings.js'
import { App } from '../../src/components/app.js'
import { render } from '../../src/ink/root.js'
import {
  autoupdatePluginsCli,
  cleanOrphanedPluginsCli,
  installPluginArchiveCli,
  listOutdatedPluginsCli,
} from '../../src/services/plugins/plugin_cli_commands.js'
import {
  PluginInstallationManager,
  type InstallationItemStatus,
} from '../../src/services/plugins/plugin_installation_manager.js'
import { installPluginOp } from '../../src/services/plugins/plugin_operations.js'
import {
  createAppStateStore,
  getDefaultAppState,
} from '../../src/state/app_state_store.js'
import { getClaudeConfigHomeDir } from '../../src/utilities/env_utils.js'
import { installPluginsHeadless } from '../../src/utilities/plugins/headless_plugin_install.js'
import {
  getInstalledPluginsV2,
  recordInstalledPlugin,
  resolveInstalledPluginEntry,
} from '../../src/utilities/plugins/installed_plugins_manager.js'
import { addMarketplace } from '../../src/utilities/plugins/marketplace_manager.js'
import {
  cleanOrphanedPluginDirectories,
  findOrphanedPluginDirectories,
} from '../../src/utilities/plugins/orphaned_plugin_filter.js'
import { checkAndAutoupdatePlugins } from '../../src/utilities/plugins/plugin_autoupdate.js'
import {
  getPluginCacheRoot,
  getPluginDataDir,
} from '../../src/utilities/plugins/plugin_directories.js'
import { runPluginStartupChecks } from '../../src/utilities/plugins/plugin_startup_check.js'
import {
  findOutdatedPlugins,
  isNewerPluginVersion,
  normalizePluginVersion,
  satisfiesHostEngineConstraint,
} from '../../src/utilities/plugins/plugin_versioning.js'
import {
  clearAllPluginCaches,
  refreshActivePlugins,
} from '../../src/utilities/plugins/refresh.js'
import {
  computeSha256Hex,
  createPluginZipBuffer,
  extractPluginZipToDir,
  isSafeZipEntryPath,
  PluginZipCache,
} from '../../src/utilities/plugins/zip_cache.js'
import { fetchAndExtractPluginArchive } from '../../src/utilities/plugins/zip_cache_adapters.js'
import { resetSettingsCache } from '../../src/utilities/settings/settings_cache.js'

function createStreams(columns = 110, rows = 35) {
  const stdout = Object.assign(new PassThrough(), {
    columns,
    rows,
    isTTY: false,
  })
  const stdin = Object.assign(new PassThrough(), {
    isTTY: false,
    setRawMode: () => {},
  })
  return { stdout, stdin }
}

function createLocalMarketplace(
  mpRoot: string,
  mpName: string,
  plugins: Array<{
    name: string
    version: string
    description?: string
    dependencies?: string[]
    engines?: Record<string, string>
  }>,
): void {
  mkdirSync(join(mpRoot, '.copilot-plugin'), { recursive: true })
  const mpEntries = []

  for (const p of plugins) {
    const plugDir = join(mpRoot, 'plugins', p.name)
    mkdirSync(join(plugDir, '.copilot-plugin'), { recursive: true })
    mkdirSync(join(plugDir, 'commands'), { recursive: true })
    writeFileSync(
      join(plugDir, '.copilot-plugin', 'plugin.json'),
      JSON.stringify(
        {
          name: p.name,
          version: p.version,
          description: p.description ?? `${p.name} plugin`,
          ...(p.dependencies ? { dependencies: p.dependencies } : {}),
        },
        null,
        2,
      ),
      'utf8',
    )
    writeFileSync(
      join(plugDir, 'commands', 'hello.md'),
      `---\ndescription: Run ${p.name}\n---\nHello from ${p.name} v${p.version}`,
      'utf8',
    )
    mpEntries.push({
      name: p.name,
      version: p.version,
      description: p.description ?? `${p.name} plugin`,
      source: `./plugins/${p.name}`,
      ...(p.dependencies ? { dependencies: p.dependencies } : {}),
      ...(p.engines ? { engines: p.engines } : {}),
    })
  }

  writeFileSync(
    join(mpRoot, '.copilot-plugin', 'marketplace.json'),
    JSON.stringify(
      {
        name: mpName,
        owner: { name: 'Test Org' },
        plugins: mpEntries,
      },
      null,
      2,
    ),
    'utf8',
  )
}

describe('Phase 13 Workstream 4 — Plugin Installation Manager, Zip Cache, Versioning, Auto-Update, Headless Install, Orphan GC & /plugin TUI', () => {
  let tempRoot: string
  let configDir: string
  let repoDir: string
  let savedConfigDir: string | undefined
  let savedPluginCacheDir: string | undefined

  beforeEach(() => {
    tempRoot = mkdtempSync(join(tmpdir(), 'copilot-p13-plugins-'))
    configDir = join(tempRoot, 'copilot-config')
    repoDir = join(tempRoot, 'workspace')
    mkdirSync(configDir, { recursive: true })
    mkdirSync(repoDir, { recursive: true })

    savedConfigDir = process.env.COPILOT_CONFIG_DIR
    savedPluginCacheDir = process.env.COPILOT_CLI_PLUGIN_CACHE_DIR
    process.env.COPILOT_CONFIG_DIR = configDir
    delete process.env.COPILOT_CLI_PLUGIN_CACHE_DIR
    getClaudeConfigHomeDir.cache.clear?.()

    resetStateForTests()
    setOriginalCwd(repoDir)
    setCwdState(repoDir)
    setProjectRoot(repoDir)
    resetSettingsCache()
    clearAllPluginCaches()
  })

  afterEach(() => {
    setInlinePlugins([])
    clearAllPluginCaches()
    resetSettingsCache()
    if (savedConfigDir === undefined) {
      delete process.env.COPILOT_CONFIG_DIR
    } else {
      process.env.COPILOT_CONFIG_DIR = savedConfigDir
    }
    if (savedPluginCacheDir === undefined) {
      delete process.env.COPILOT_CLI_PLUGIN_CACHE_DIR
    } else {
      process.env.COPILOT_CLI_PLUGIN_CACHE_DIR = savedPluginCacheDir
    }
    getClaudeConfigHomeDir.cache.clear?.()
    rmSync(tempRoot, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 50,
    })
  })

  test('createPluginZipBuffer + extractPluginZipToDir round-trips files and strictly blocks Zip-Slip path traversal before writing any file', async () => {
    const validZip = createPluginZipBuffer({
      '.copilot-plugin/plugin.json': JSON.stringify({
        name: 'zip-demo',
        version: '1.0.0',
      }),
      'commands/run.md': new TextEncoder().encode('# Run command'),
    })
    expect(Buffer.isBuffer(validZip)).toBe(true)

    const destDir = join(tempRoot, 'extracted-valid')
    const res = await extractPluginZipToDir(validZip, destDir)
    expect(res.sha256).toBe(computeSha256Hex(validZip))
    expect(res.extractedFiles).toEqual([
      '.copilot-plugin/plugin.json',
      'commands/run.md',
    ])
    expect(
      JSON.parse(
        readFileSync(join(destDir, '.copilot-plugin', 'plugin.json'), 'utf8'),
      ).name,
    ).toBe('zip-demo')
    expect(readFileSync(join(destDir, 'commands', 'run.md'), 'utf8')).toBe(
      '# Run command',
    )

    // Path safety checks
    expect(isSafeZipEntryPath('.copilot-plugin/plugin.json', destDir)).toBe(
      true,
    )
    expect(isSafeZipEntryPath('../escape.txt', destDir)).toBe(false)
    expect(isSafeZipEntryPath('sub/../../escape.txt', destDir)).toBe(false)
    expect(isSafeZipEntryPath('/etc/passwd', destDir)).toBe(false)
    expect(isSafeZipEntryPath('\\Windows\\System32\\cmd.exe', destDir)).toBe(
      false,
    )
    expect(isSafeZipEntryPath('C:\\evil.dll', destDir)).toBe(false)
    expect(isSafeZipEntryPath('D:relative.txt', destDir)).toBe(false)
    expect(isSafeZipEntryPath('bad\0name.txt', destDir)).toBe(false)

    // Malicious Zip-Slip archives must reject BEFORE creating destDir or writing preceding entries
    const attackVectors = [
      '../outside.txt',
      'nested/../../outside2.txt',
      '/abs/unix/path.txt',
      '\\abs\\win\\path.txt',
      'C:\\drive_escape.txt',
      'C:drive_rel.txt',
    ]

    for (let i = 0; i < attackVectors.length; i++) {
      const badEntry = attackVectors[i]!
      const maliciousZip = createPluginZipBuffer({
        ' innocent_first.txt': 'should-never-be-written',
        [badEntry]: 'pwned',
      })
      const targetDir = join(tempRoot, `slip-attempt-${i}`)
      await expect(
        extractPluginZipToDir(maliciousZip, targetDir),
      ).rejects.toThrow(/Zip-Slip|Unsafe ZIP|escaped/i)
      expect(existsSync(join(targetDir, ' innocent_first.txt'))).toBe(false)
      expect(existsSync(join(tempRoot, 'outside.txt'))).toBe(false)
      expect(existsSync(join(tempRoot, 'outside2.txt'))).toBe(false)
    }
  })

  test('PluginZipCache + fetchAndExtractPluginArchive handle SHA-256 storage, TTL/max-entry eviction, corruption guard, and local/HTTP caching', async () => {
    let clockMs = 1_700_000_000_000
    const cacheRoot = join(tempRoot, 'zip-cache-store')
    const cache = new PluginZipCache({
      cacheDir: cacheRoot,
      ttlMs: 60_000,
      maxEntries: 2,
      now: () => clockMs,
    })

    const zipA = createPluginZipBuffer({
      '.copilot-plugin/plugin.json': JSON.stringify({
        name: 'plug-a',
        version: '1.0.0',
      }),
    })
    const zipB = createPluginZipBuffer({
      '.copilot-plugin/plugin.json': JSON.stringify({
        name: 'plug-b',
        version: '1.0.0',
      }),
    })
    const zipC = createPluginZipBuffer({
      '.copilot-plugin/plugin.json': JSON.stringify({
        name: 'plug-c',
        version: '1.0.0',
      }),
    })

    const putA = cache.put(zipA)
    expect(putA.zipPath).toBe(join(cacheRoot, 'zips', `${putA.sha256}.zip`))
    expect(existsSync(putA.zipPath)).toBe(true)
    expect(cache.has(putA.sha256)).toBe(true)

    clockMs += 1000
    const putB = cache.put(zipB)
    clockMs += 1000
    const putC = cache.put(zipC)

    // maxEntries=2 evicts oldest (zipA)
    expect(cache.has(putA.sha256)).toBe(false)
    expect(cache.has(putB.sha256)).toBe(true)
    expect(cache.has(putC.sha256)).toBe(true)
    expect(cache.list().length).toBe(2)

    // Advance past 60s TTL -> evictExpired removes expired archives
    clockMs += 120_000
    const evicted = cache.evictExpired()
    expect(evicted.evictedSha256s.length).toBe(2)
    expect(evicted.freedBytes).toBeGreaterThan(0)
    expect(cache.list().length).toBe(0)

    // Tamper/corruption detection
    const putFresh = cache.put(zipA)
    writeFileSync(putFresh.zipPath, 'corrupted-zip-bytes', 'utf8')
    expect(cache.get(putFresh.sha256)).toBeNull()
    expect(existsSync(putFresh.zipPath)).toBe(false)

    // fetchAndExtractPluginArchive with HTTP URL + mock fetchFn + cache reuse
    let fetchCalls = 0
    const mockFetch = (async (_input: RequestInfo | URL) => {
      fetchCalls++
      return new Response(new Uint8Array(zipB), {
        status: 200,
        headers: { 'content-type': 'application/zip' },
      })
    }) as unknown as typeof fetch

    const httpCache = new PluginZipCache({ cacheDir: join(tempRoot, 'http-c') })
    const url = 'https://plugins.example.test/releases/plug-b-1.0.0.zip'

    const firstFetch = await fetchAndExtractPluginArchive(
      url,
      join(tempRoot, 'http-ext-1'),
      { cache: httpCache, fetchFn: mockFetch },
    )
    expect(firstFetch.fromCache).toBe(false)
    expect(firstFetch.sha256).toBe(computeSha256Hex(zipB))
    expect(fetchCalls).toBe(1)

    // Second fetch by expectedSha256 hits cache without calling fetchFn
    const secondFetch = await fetchAndExtractPluginArchive(
      url,
      join(tempRoot, 'http-ext-2'),
      {
        cache: httpCache,
        expectedSha256: firstFetch.sha256,
        fetchFn: mockFetch,
      },
    )
    expect(secondFetch.fromCache).toBe(true)
    expect(fetchCalls).toBe(1)

    // Third fetch by URL alone also hits source-indexed cache without calling fetchFn
    const thirdFetch = await fetchAndExtractPluginArchive(
      url,
      join(tempRoot, 'http-ext-3'),
      { cache: httpCache, fetchFn: mockFetch },
    )
    expect(thirdFetch.fromCache).toBe(true)
    expect(fetchCalls).toBe(1)

    // SHA-256 mismatch is rejected before extraction
    const localZipPath = join(tempRoot, 'local-plug-c.zip')
    writeFileSync(localZipPath, zipC)
    await expect(
      fetchAndExtractPluginArchive(
        localZipPath,
        join(tempRoot, 'mismatch-dest'),
        { expectedSha256: '0'.repeat(64) },
      ),
    ).rejects.toThrow(/SHA-256 mismatch/i)
  })

  test('plugin_versioning normalizes SemVer, checks engine constraints, and finds outdated plugins across marketplaces', async () => {
    expect(normalizePluginVersion('v1.2.3')).toBe('1.2.3')
    expect(normalizePluginVersion('  1.4  ')).toBe('1.4.0')
    expect(normalizePluginVersion('2.0.0-rc.1')).toBe('2.0.0-rc.1')
    expect(normalizePluginVersion('not-a-version')).toBeNull()
    expect(normalizePluginVersion(undefined)).toBeNull()

    expect(isNewerPluginVersion('1.0.0', '1.2.0')).toBe(true)
    expect(isNewerPluginVersion('1.2.0', '1.2.0')).toBe(false)
    expect(isNewerPluginVersion('1.2.0', '1.1.9')).toBe(false)
    expect(isNewerPluginVersion('1.0.0-beta.1', '1.0.0')).toBe(true)
    expect(isNewerPluginVersion('unknown', '0.1.0')).toBe(true)
    expect(isNewerPluginVersion('1.0.0', 'invalid')).toBe(false)

    expect(satisfiesHostEngineConstraint(undefined, '0.1.0')).toBe(true)
    expect(satisfiesHostEngineConstraint('>=0.1.0 <2.0.0', '1.2.0')).toBe(true)
    expect(satisfiesHostEngineConstraint('^2.0.0', '1.9.0')).toBe(false)

    const mpDir = join(tempRoot, 'ver-mp')
    createLocalMarketplace(mpDir, 'ver-mp', [
      { name: 'alpha', version: '1.0.0' },
      { name: 'beta', version: '2.0.0' },
    ])
    await addMarketplace({ source: 'directory', path: mpDir })
    await installPluginOp('alpha@ver-mp', 'user')
    await installPluginOp('beta@ver-mp', 'user')

    expect(findOutdatedPlugins()).toEqual([])

    // Upgrade alpha to 1.3.0 in marketplace while beta stays at 2.0.0
    createLocalMarketplace(mpDir, 'ver-mp', [
      { name: 'alpha', version: '1.3.0' },
      { name: 'beta', version: '2.0.0' },
    ])

    const outdated = await listOutdatedPluginsCli()
    expect(outdated.length).toBe(1)
    expect(outdated[0]?.pluginId).toBe('alpha@ver-mp')
    expect(outdated[0]?.currentVersion).toBe('1.0.0')
    expect(outdated[0]?.latestVersion).toBe('1.3.0')
  })

  test('installPluginsHeadless installs both marketplace specs and local/HTTP .zip archives with manifest validation', async () => {
    const mpDir = join(tempRoot, 'headless-mp')
    createLocalMarketplace(mpDir, 'headless-mp', [
      { name: 'mp-tool', version: '1.1.0' },
    ])
    await addMarketplace({ source: 'directory', path: mpDir })

    const localZipFile = join(tempRoot, 'zip-skill-1.2.0.zip')
    writeFileSync(
      localZipFile,
      createPluginZipBuffer({
        '.copilot-plugin/plugin.json': JSON.stringify({
          name: 'local-archive-plug',
          version: '1.2.0',
          description: 'Installed from local zip',
        }),
        'commands/ping.md': '---\ndescription: Ping from zip\n---\nZip pong!',
      }),
    )

    const remoteZipBuf = createPluginZipBuffer({
      '.copilot-plugin/plugin.json': JSON.stringify({
        name: 'remote-archive-plug',
        version: '2.4.0',
        description: 'Installed from HTTPS zip',
      }),
    })
    const invalidZipFile = join(tempRoot, 'broken-plugin.zip')
    writeFileSync(
      invalidZipFile,
      createPluginZipBuffer({
        'README.md': 'Missing plugin.json manifest',
      }),
    )

    const mockFetch = (async () =>
      new Response(new Uint8Array(remoteZipBuf), {
        status: 200,
      })) as unknown as typeof fetch

    const result = await installPluginsHeadless(
      [
        'mp-tool@headless-mp',
        localZipFile,
        'https://cdn.example.test/remote-archive-plug.zip',
        invalidZipFile,
      ],
      {
        scope: 'user',
        continueOnError: true,
        fetchFn: mockFetch,
      },
    )

    expect(result.installed).toEqual([
      { pluginId: 'mp-tool@headless-mp', version: '1.1.0' },
      { pluginId: 'local-archive-plug@archive', version: '1.2.0' },
      { pluginId: 'remote-archive-plug@archive', version: '2.4.0' },
    ])
    expect(result.failed.length).toBe(1)
    expect(result.failed[0]?.spec).toBe(invalidZipFile)

    const store = createAppStateStore()
    const summary = await refreshActivePlugins(store.setState)
    expect(summary.enabled.map(p => p.source)).toContain('mp-tool@headless-mp')
    expect(summary.enabled.map(p => p.source)).toContain(
      'local-archive-plug@archive',
    )
    expect(summary.enabled.map(p => p.source)).toContain(
      'remote-archive-plug@archive',
    )
    expect(summary.commands.map(c => c.name)).toContain(
      'local-archive-plug:ping',
    )
  })

  test('checkAndAutoupdatePlugins, runPluginStartupChecks, and cleanOrphanedPluginDirectories handle updates, missing path repair, dependencies, and orphan GC', async () => {
    const mpDir = join(tempRoot, 'maint-mp')
    createLocalMarketplace(mpDir, 'maint-mp', [
      { name: 'updatable', version: '1.0.0' },
      { name: 'pinned', version: '1.0.0' },
      {
        name: 'dependent-app',
        version: '1.0.0',
        dependencies: ['missing-base@maint-mp'],
      },
    ])
    await addMarketplace({ source: 'directory', path: mpDir })
    await installPluginOp('updatable@maint-mp', 'user')
    await installPluginOp('pinned@maint-mp', 'user')

    // Manually install dependent-app whose dependency missing-base is absent
    const depInstallDir = join(getPluginCacheRoot(), 'maint-mp', 'dependent-app', '1.0.0')
    mkdirSync(join(depInstallDir, '.copilot-plugin'), { recursive: true })
    writeFileSync(
      join(depInstallDir, '.copilot-plugin', 'plugin.json'),
      JSON.stringify({
        name: 'dependent-app',
        version: '1.0.0',
        dependencies: ['missing-base@maint-mp'],
      }),
      'utf8',
    )
    recordInstalledPlugin('dependent-app@maint-mp', {
      scope: 'user',
      installPath: depInstallDir,
      version: '1.0.0',
      installedAt: new Date().toISOString(),
    })

    const oldUpdatablePath =
      resolveInstalledPluginEntry('updatable@maint-mp')!.installPath

    // Bump marketplace versions to 1.5.0
    createLocalMarketplace(mpDir, 'maint-mp', [
      { name: 'updatable', version: '1.5.0' },
      { name: 'pinned', version: '1.5.0' },
    ])

    // Dry-run autoupdate with pinned exclusion
    const dryRunRes = await checkAndAutoupdatePlugins({
      dryRun: true,
      pinnedPlugins: new Set(['pinned@maint-mp']),
    })
    expect(dryRunRes.checked).toBe(3)
    expect(dryRunRes.skippedPinned).toEqual(['pinned@maint-mp'])
    expect(dryRunRes.updated).toEqual([
      {
        pluginId: 'updatable@maint-mp',
        fromVersion: '1.0.0',
        toVersion: '1.5.0',
      },
    ])
    expect(
      getInstalledPluginsV2(true).plugins['updatable@maint-mp']?.[0]?.version,
    ).toBe('1.0.0')

    // Live autoupdate updates updatable@maint-mp to 1.5.0 and marks 1.0.0 orphaned
    const liveRes = await autoupdatePluginsCli({
      pinnedPlugins: new Set(['pinned@maint-mp']),
    })
    expect(liveRes.updated.length).toBe(1)
    expect(
      getInstalledPluginsV2(true).plugins['updatable@maint-mp']?.[0]?.version,
    ).toBe('1.5.0')
    const newUpdatablePath =
      resolveInstalledPluginEntry('updatable@maint-mp')!.installPath
    expect(newUpdatablePath).not.toBe(oldUpdatablePath)
    expect(existsSync(join(oldUpdatablePath, '.orphaned_at'))).toBe(true)

    // Also create an unreferenced plugin data directory
    const orphanDataDir = getPluginDataDir('deleted-plugin@maint-mp', true)
    writeFileSync(join(orphanDataDir, 'state.json'), '{"stale":true}', 'utf8')
    const activeDataDir = getPluginDataDir('updatable@maint-mp', true)
    writeFileSync(join(activeDataDir, 'state.json'), '{"active":true}', 'utf8')

    // Orphan discovery finds old v1.0.0 snapshot + deleted-plugin data dir, never active paths
    const orphans = await findOrphanedPluginDirectories()
    expect(orphans).toContain(oldUpdatablePath)
    expect(orphans).toContain(orphanDataDir)
    expect(orphans).not.toContain(newUpdatablePath)
    expect(orphans).not.toContain(activeDataDir)

    const previewClean = await cleanOrphanedPluginDirectories({ dryRun: true })
    expect(previewClean.removedPaths.length).toBe(2)
    expect(previewClean.freedBytes).toBeGreaterThan(0)
    expect(existsSync(oldUpdatablePath)).toBe(true)

    const actualClean = await cleanOrphanedPluginsCli()
    expect(actualClean.removedPaths.length).toBe(2)
    expect(existsSync(oldUpdatablePath)).toBe(false)
    expect(existsSync(orphanDataDir)).toBe(false)
    expect(existsSync(newUpdatablePath)).toBe(true)
    expect(existsSync(activeDataDir)).toBe(true)

    // Delete pinned@maint-mp's physical installPath to test runPluginStartupChecks + autoRepairMissing
    const pinnedPath =
      resolveInstalledPluginEntry('pinned@maint-mp')!.installPath
    rmSync(pinnedPath, { recursive: true, force: true })

    const brokenCheck = await runPluginStartupChecks()
    expect(brokenCheck.missingInstallPaths).toContain(pinnedPath)
    expect(brokenCheck.healthyCount).toBe(1) // updatable@maint-mp is healthy; pinned is missing; dependent-app has broken dep
    expect(
      brokenCheck.dependencyWarnings.some(w =>
        w.includes('missing-base@maint-mp'),
      ),
    ).toBe(true)

    const repairedCheck = await runPluginStartupChecks({
      autoRepairMissing: true,
    })
    expect(repairedCheck.missingInstallPaths).toEqual([])
    expect(repairedCheck.healthyCount).toBe(2) // updatable + repaired pinned
  })

  test('PluginInstallationManager transitions pending -> installing -> installed | failed and syncs AppState', async () => {
    const mpDir = join(tempRoot, 'mgr-mp')
    createLocalMarketplace(mpDir, 'mgr-mp', [
      { name: 'one', version: '1.0.0' },
      { name: 'two', version: '1.0.0' },
    ])

    const store = createAppStateStore()
    const seenTransitions: Array<{
      kind: string
      id: string
      status: InstallationItemStatus
    }> = []

    const manager = new PluginInstallationManager({
      setAppState: store.setState,
      concurrency: 1,
    })
    const unsubscribe = manager.subscribe(ev => {
      seenTransitions.push({ kind: ev.kind, id: ev.id, status: ev.status })
    })

    // 1. Sync marketplace via manager
    const mpSync = await manager.syncMarketplaces([
      { source: 'directory', path: mpDir },
    ])
    expect(mpSync.synced).toEqual(['mgr-mp'])
    expect(mpSync.failed).toEqual([])

    // 2. Install valid + non-existent plugin with concurrency=1
    const installRes = await manager.installPlugins([
      'one@mgr-mp',
      'nonexistent@mgr-mp',
    ])
    expect(installRes.installed).toEqual([
      { pluginId: 'one@mgr-mp', version: '1.0.0' },
    ])
    expect(installRes.failed.length).toBe(1)

    const oneStatuses = seenTransitions
      .filter(e => e.kind === 'plugin' && e.id === 'one@mgr-mp')
      .map(e => e.status)
    expect(oneStatuses).toEqual(['pending', 'installing', 'installed'])

    const failStatuses = seenTransitions
      .filter(e => e.kind === 'plugin' && e.id === 'nonexistent@mgr-mp')
      .map(e => e.status)
    expect(failStatuses).toEqual(['pending', 'installing', 'failed'])

    const snapshot = manager.getStatusSnapshot()
    expect(
      store.getState().plugins.installationStatus.plugins.map(p => p.status),
    ).toEqual(['installed', 'failed'])
    expect(snapshot.marketplaces[0]?.status).toBe('installed')

    // 3. Bump one@mgr-mp to 1.2.0 and test updateAllOutdated()
    createLocalMarketplace(mpDir, 'mgr-mp', [
      { name: 'one', version: '1.2.0' },
      { name: 'two', version: '1.0.0' },
    ])
    const updateRes = await manager.updateAllOutdated()
    expect(updateRes.updated).toEqual([
      {
        pluginId: 'one@mgr-mp',
        fromVersion: '1.0.0',
        toVersion: '1.2.0',
      },
    ])

    manager.clearCompleted()
    expect(manager.getStatusSnapshot().plugins).toEqual([])
    expect(manager.getStatusSnapshot().marketplaces).toEqual([])
    unsubscribe()
  })

  test('<PluginSettings /> renders live installationStatus banner, Discover .zip install, Installed outdated indicators, and Marketplaces orphan cleanup', async () => {
    const mpDir = join(tempRoot, 'tui-mp')
    createLocalMarketplace(mpDir, 'tui-mp', [
      { name: 'linter-pro', version: '1.0.0', description: 'Smart linter' },
    ])
    await addMarketplace({ source: 'directory', path: mpDir })
    await installPluginOp('linter-pro@tui-mp', 'user')

    // Also install a zip archive via CLI helper to verify it appears in Installed tab
    const zipPath = join(tempRoot, 'formatter-zip.zip')
    writeFileSync(
      zipPath,
      createPluginZipBuffer({
        '.copilot-plugin/plugin.json': JSON.stringify({
          name: 'fmt-archive',
          version: '0.5.0',
        }),
      }),
    )
    await installPluginArchiveCli(zipPath)

    // Bump linter-pro in marketplace to 1.2.0 so it shows as outdated in Installed tab
    createLocalMarketplace(mpDir, 'tui-mp', [
      { name: 'linter-pro', version: '1.2.0', description: 'Smart linter' },
    ])

    const store = createAppStateStore(getDefaultAppState())
    await refreshActivePlugins(store.setState)

    // Simulate an active background installation in AppState
    store.setState(prev => ({
      ...prev,
      plugins: {
        ...prev.plugins,
        installationStatus: {
          marketplaces: [],
          plugins: [
            {
              id: 'bg-worker@tui-mp',
              name: 'bg-worker',
              status: 'installing',
            },
          ],
        },
      },
    }))

    const { stdout, stdin } = createStreams()
    const inst = render(
      <App store={store}>
        <PluginSettings onComplete={() => {}} />
      </App>,
      { stdout, stdin },
    )
    inst.flush()

    const discoverScreen = inst.ink.getPlainScreenLines().join('\n')
    expect(discoverScreen).toContain('Plugins & Marketplaces')
    expect(discoverScreen).toContain('[Discover]')
    expect(discoverScreen).toContain('bg-worker@tui-mp (installing)')
    expect(discoverScreen).toContain('Install from .zip path/URL')
    expect(discoverScreen).toContain('linter-pro@tui-mp')

    // Switch to Installed tab via Tab key
    stdin.write('\t')
    inst.flush()
    const installedScreen = inst.ink.getPlainScreenLines().join('\n')
    expect(installedScreen).toContain('[Installed]')
    expect(installedScreen).toContain('Update all outdated plugins (1)')
    expect(installedScreen).toContain('v1.0.0 -> v1.2.0 update available')
    expect(installedScreen).toContain('fmt-archive@archive')

    // Move down to linter-pro@tui-mp and open individual plugin actions submenu
    stdin.write('\x1b[B')
    stdin.write('\r')
    inst.flush()
    const submenuScreen = inst.ink.getPlainScreenLines().join('\n')
    expect(submenuScreen).toContain('Toggle Enable/Disable')
    expect(submenuScreen).toContain('Update (1.0.0 -> 1.2.0)')
    expect(submenuScreen).toContain('Uninstall')

    // Select "Back to installed plugins" (option 4 -> 3 down arrows + Enter), then Tab to Marketplaces tab
    stdin.write('\x1b[B')
    stdin.write('\x1b[B')
    stdin.write('\x1b[B')
    stdin.write('\r')
    inst.flush()
    expect(inst.ink.getPlainScreenLines().join('\n')).toContain(
      'Update all outdated plugins (1)',
    )

    stdin.write('\t')
    inst.flush()
    const marketplacesScreen = inst.ink.getPlainScreenLines().join('\n')
    expect(marketplacesScreen).toContain('[Marketplaces]')
    expect(marketplacesScreen).toContain('Clean orphaned plugin cache')

    // Trigger "Clean orphaned plugin cache" (option 3 -> 2 down arrows + Enter)
    stdin.write('\x1b[B')
    stdin.write('\x1b[B')
    stdin.write('\r')
    await new Promise(r => setTimeout(r, 30))
    inst.flush()
    expect(inst.ink.getPlainScreenLines().join('\n')).toContain(
      'Cleaned 0 orphaned plugin directories',
    )

    // Tab to Errors tab
    stdin.write('\t')
    inst.flush()
    expect(inst.ink.getPlainScreenLines().join('\n')).toContain('[Errors]')
    expect(inst.ink.getPlainScreenLines().join('\n')).toContain(
      'No plugin errors.',
    )

    inst.unmount()
  })
})
