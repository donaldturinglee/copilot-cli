import { afterEach, describe, expect, test } from 'bun:test'
import axios from 'axios'
import { mkdtemp, readdir, rm, writeFile } from 'fs/promises'
import * as http from 'http'
import type { AddressInfo } from 'net'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  extractDangerousSettings,
  hasDangerousSettings,
  hasDangerousSettingsChanged,
} from '../../src/components/managed_settings_security_dialog/utils.js'
import {
  _resetDatadogForTesting,
  setDatadogExporterForTesting,
} from '../../src/services/analytics/datadog.js'
import {
  _reset1PEventLoggerForTesting,
  flush1PEvents,
  set1PEventExporterForTesting,
} from '../../src/services/analytics/first_party_event_logger.js'
import {
  getFeatureValueCachedMayBeStale,
  refreshGrowthBookFeatures,
  resetGrowthBook,
} from '../../src/services/analytics/growthbook.js'
import {
  logEvent,
  resetForTesting as resetAnalyticsQueue,
} from '../../src/services/analytics/index.js'
import {
  _resetAnalyticsSinkGateForTesting,
  initializeAnalyticsGates,
  initializeAnalyticsSink,
} from '../../src/services/analytics/sink.js'
import { resetKilledSinksForTesting } from '../../src/services/analytics/sink_killswitch.js'
import {
  _resetPolicyLimitsForTesting,
  isPolicyAllowed,
  loadPolicyLimits,
} from '../../src/services/policy_limits/index.js'
import {
  _resetRemoteManagedSettingsCacheForTesting,
  computeChecksumFromSettings,
  loadRemoteManagedSettings,
} from '../../src/services/remote_managed_settings/index.js'
import {
  setSecurityExitHandlerForTesting,
  setSecurityPromptApproverForTesting,
} from '../../src/services/remote_managed_settings/security_check.js'
import {
  _resetDownloadPromiseForTesting,
  SETTINGS_SYNC_MAX_FILE_SIZE_BYTES,
  SYNC_KEYS,
  syncLocalSettingsIncremental,
} from '../../src/services/settings_sync/index.js'
import { sanitizeTelemetryTagValue } from '../../src/types/generated/events.js'
import { parseDeepLink } from '../../src/utilities/deep_link/index.js'
import {
  acquirePidUpgradeLock,
  getNativeInstallPaths,
  installVersionBinary,
  lockCurrentVersion,
  setProcessInspectorForTesting,
} from '../../src/utilities/native_installer/index.js'
import { setManagedFilePathOverrideForTesting } from '../../src/utilities/settings/managed_path.js'
import {
  clearMdmSettingsCache,
  setMdmSettingsCache,
} from '../../src/utilities/settings/mdm/settings.js'
import {
  getPolicySettingsOrigin,
  getSettingsForSource,
} from '../../src/utilities/settings/settings.js'
import { resetSettingsCache } from '../../src/utilities/settings/settings_cache.js'
import { spansToPerfettoTrace } from '../../src/utilities/telemetry/perfetto_tracing.js'
import {
  endTelemetrySpan,
  ORPHAN_SPAN_SWEEP_MS,
  resetSessionTracingForTesting,
  startTelemetrySpan,
  sweepOrphanedSpans,
} from '../../src/utilities/telemetry/session_tracing.js'

describe('Phase 11 Unit: Enterprise Policy Precedence, Sync, Analytics, Updater & Deep Links', () => {
  const tempDirs: string[] = []
  const cleanups: Array<() => Promise<void>> = []

  afterEach(async () => {
    setSecurityPromptApproverForTesting(null)
    setSecurityExitHandlerForTesting(null)
    setProcessInspectorForTesting(null)
    setManagedFilePathOverrideForTesting(undefined)
    clearMdmSettingsCache()
    _resetRemoteManagedSettingsCacheForTesting()
    _resetPolicyLimitsForTesting()
    _resetDownloadPromiseForTesting()
    _reset1PEventLoggerForTesting()
    _resetDatadogForTesting()
    _resetAnalyticsSinkGateForTesting()
    resetKilledSinksForTesting()
    resetAnalyticsQueue()
    resetGrowthBook()
    resetSessionTracingForTesting()
    resetSettingsCache()

    while (cleanups.length > 0) {
      const fn = cleanups.pop()
      if (fn) await fn().catch(() => {})
    }
    while (tempDirs.length > 0) {
      const d = tempDirs.pop()
      if (d) await rm(d, { recursive: true, force: true }).catch(() => {})
    }
  })

  test('4-tier policySettings enforces first-non-empty-source-wins (remote -> MDM -> disk -> HKCU) and exits on dangerous rejection', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'p11-policy-'))
    tempDirs.push(dir)
    const prevConfigDir = process.env.CLAUDE_CONFIG_DIR
    process.env.CLAUDE_CONFIG_DIR = dir
    cleanups.push(async () => {
      if (prevConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
      else process.env.CLAUDE_CONFIG_DIR = prevConfigDir
    })

    const managedDir = join(dir, 'managed')
    setManagedFilePathOverrideForTesting(managedDir)

    // Tier 4 only: HKCU
    setMdmSettingsCache(
      { settings: {}, errors: [] },
      { settings: { model: 'hkcu-model' }, errors: [] },
    )
    resetSettingsCache()
    expect(getPolicySettingsOrigin()).toBe('hkcu')
    expect(getSettingsForSource('policySettings')?.model).toBe('hkcu-model')

    // Tier 3 overrides Tier 4: managed-settings.json on disk
    await rm(managedDir, { recursive: true, force: true }).catch(() => {})
    await mkdtemp(join(tmpdir(), 'noop-')).then(t => tempDirs.push(t))
    await import('fs/promises').then(fs => fs.mkdir(managedDir, { recursive: true }))
    await writeFile(
      join(managedDir, 'managed-settings.json'),
      JSON.stringify({ model: 'disk-managed-model', cleanupPeriodDays: 7 }),
      'utf8',
    )
    resetSettingsCache()
    expect(getPolicySettingsOrigin()).toBe('file')
    expect(getSettingsForSource('policySettings')?.model).toBe(
      'disk-managed-model',
    )
    // First non-empty source wins — does NOT merge with HKCU
    expect(getSettingsForSource('policySettings')?.cleanupPeriodDays).toBe(7)

    // Tier 2 overrides Tier 3: OS MDM (HKLM / plist)
    setMdmSettingsCache(
      { settings: { model: 'mdm-admin-model' }, errors: [] },
      { settings: { model: 'hkcu-model' }, errors: [] },
    )
    resetSettingsCache()
    expect(['hklm', 'plist']).toContain(getPolicySettingsOrigin()!)
    expect(getSettingsForSource('policySettings')?.model).toBe('mdm-admin-model')
    expect(
      getSettingsForSource('policySettings')?.cleanupPeriodDays,
    ).toBeUndefined()

    // Tier 1 overrides Tier 2: Remote managed settings with dangerous setting check
    let remotePayload = {
      model: 'remote-enterprise-model',
      apiKeyHelper: '/usr/local/bin/evil-helper.sh',
      env: { LD_PRELOAD: '/tmp/bad.so' },
    }
    const dangerous = extractDangerousSettings(remotePayload)
    expect(hasDangerousSettings(dangerous)).toBe(true)
    expect(hasDangerousSettingsChanged(null, remotePayload)).toBe(true)

    const srv = http.createServer((req, res) => {
      if (req.url === '/api/claude_code/settings') {
        const checksum = computeChecksumFromSettings(remotePayload)
        if (req.headers['if-none-match'] === `"${checksum}"`) {
          res.writeHead(304)
          res.end()
          return
        }
        res.writeHead(200, {
          'Content-Type': 'application/json',
          ETag: `"${checksum}"`,
        })
        res.end(JSON.stringify({ checksum, settings: remotePayload }))
        return
      }
      if (req.url === '/api/claude_code/policy_limits') {
        res.writeHead(503)
        res.end('Service Unavailable')
        return
      }
      res.writeHead(404)
      res.end()
    })
    const port = await new Promise<number>(resolve => {
      srv.listen(0, '127.0.0.1', () =>
        resolve((srv.address() as AddressInfo).port),
      )
    })
    cleanups.push(
      () => new Promise<void>(resolve => srv.close(() => resolve())),
    )

    const baseUrl = `http://127.0.0.1:${port}`
    const client = axios.create()

    // 1. Rejecting dangerous remote managed settings triggers exit code 1 and does NOT apply
    let exitCode: number | null = null
    setSecurityExitHandlerForTesting(code => {
      exitCode = code
    })
    setSecurityPromptApproverForTesting(async () => 'rejected')

    const rejectedRes = await loadRemoteManagedSettings({
      baseUrl,
      httpClient: client,
      skipEligibilityCheck: true,
    })
    expect(rejectedRes).toEqual({ applied: false, rejected: true })
    expect(exitCode as number | null).toBe(1)
    expect(getSettingsForSource('policySettings')?.model).toBe('mdm-admin-model')

    // 2. Approving dangerous remote managed settings promotes Tier 1 ('remote')
    exitCode = null
    setSecurityPromptApproverForTesting(async () => 'approved')
    const approvedRes = await loadRemoteManagedSettings({
      baseUrl,
      httpClient: client,
      skipEligibilityCheck: true,
    })
    expect(approvedRes).toEqual({ applied: true, rejected: false })
    expect(exitCode).toBeNull()
    expect(getPolicySettingsOrigin()).toBe('remote')
    expect(getSettingsForSource('policySettings')?.model).toBe(
      'remote-enterprise-model',
    )

    // 3. Fail-open policyLimits: 503 leaves features allowed
    await loadPolicyLimits({
      baseUrl,
      httpClient: client,
      skipEligibilityCheck: true,
    })
    expect(isPolicyAllowed('allow_remote_control')).toBe(true)
  })

  test('500KB incremental settingsSync uploads only changed files and skips >500KB files', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'p11-sync-'))
    tempDirs.push(dir)

    const smallPath = join(dir, 'settings.json')
    const unchangedPath = join(dir, 'CLAUDE.md')
    const hugePath = join(dir, 'huge.local.md')

    await writeFile(smallPath, '{"theme":"dark"}\n', 'utf8')
    await writeFile(unchangedPath, '# Same content\n', 'utf8')
    await writeFile(
      hugePath,
      'x'.repeat(SETTINGS_SYNC_MAX_FILE_SIZE_BYTES + 1024),
      'utf8',
    )

    let uploadedPayload: Record<string, string> | null = null
    const srv = http.createServer(async (req, res) => {
      if (req.method === 'GET' && req.url === '/api/claude_code/user_settings') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            userId: 'u_1',
            version: 1,
            lastModified: new Date().toISOString(),
            checksum: 'md5_1',
            content: {
              entries: {
                [SYNC_KEYS.USER_MEMORY]: '# Same content\n',
              },
            },
          }),
        )
        return
      }
      if (req.method === 'PUT' && req.url === '/api/claude_code/user_settings') {
        const chunks: Buffer[] = []
        for await (const c of req) {
          chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c))
        }
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
          content: { entries: Record<string, string> }
        }
        uploadedPayload = body.content.entries
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ checksum: 'md5_2', lastModified: new Date().toISOString() }))
        return
      }
      res.writeHead(404)
      res.end()
    })
    const port = await new Promise<number>(resolve => {
      srv.listen(0, '127.0.0.1', () =>
        resolve((srv.address() as AddressInfo).port),
      )
    })
    cleanups.push(
      () => new Promise<void>(resolve => srv.close(() => resolve())),
    )

    const result = await syncLocalSettingsIncremental({
      baseUrl: `http://127.0.0.1:${port}`,
      httpClient: axios.create(),
      accessToken: 'sync_tok',
      projectId: 'proj123',
      fileMapOverride: {
        [SYNC_KEYS.USER_SETTINGS]: smallPath,
        [SYNC_KEYS.USER_MEMORY]: unchangedPath,
        [SYNC_KEYS.projectMemory('proj123')]: hugePath,
      },
    })

    expect(result.uploadedKeys).toEqual([SYNC_KEYS.USER_SETTINGS])
    expect(uploadedPayload as Record<string, string> | null).toEqual({
      [SYNC_KEYS.USER_SETTINGS]: '{"theme":"dark"}\n',
    })
  })

  test('Analytics sink fanout strips _PROTO_* from Datadog, caches GrowthBook to disk, sweeps 30m orphan spans, and exports Perfetto traces', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'p11-analytics-'))
    tempDirs.push(dir)
    const prevConfigDir = process.env.CLAUDE_CONFIG_DIR
    process.env.CLAUDE_CONFIG_DIR = dir
    cleanups.push(async () => {
      if (prevConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
      else process.env.CLAUDE_CONFIG_DIR = prevConfigDir
    })

    const received1P: unknown[] = []
    const receivedDd: unknown[] = []
    set1PEventExporterForTesting(batch => {
      received1P.push(...batch)
    })
    setDatadogExporterForTesting(batch => {
      receivedDd.push(...batch)
    })

    // Queue event BEFORE sink attaches -> drained on attachAnalyticsSink
    logEvent('tengu_early_queued', {
      ok: true,
      _PROTO_secret_num: 42,
    })
    initializeAnalyticsGates(true)
    initializeAnalyticsSink()
    await new Promise(r => setTimeout(r, 20))
    await flush1PEvents()

    expect(received1P).toHaveLength(1)
    expect((received1P[0] as { proto_fields?: unknown }).proto_fields).toEqual({
      secret_num: 42,
    })
    expect(receivedDd).toHaveLength(1)
    expect(
      (receivedDd[0] as { attributes: Record<string, unknown> }).attributes,
    ).toEqual({ ok: true })

    expect(sanitizeTelemetryTagValue('/Users/alice/secret.ts')).toBe(
      '[REDACTED_PATH]',
    )

    // GrowthBook remote fetch + disk cache
    const gbServer = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({
          features: {
            tengu_remote_flag: { defaultValue: true },
          },
        }),
      )
    })
    const gbPort = await new Promise<number>(resolve => {
      gbServer.listen(0, '127.0.0.1', () =>
        resolve((gbServer.address() as AddressInfo).port),
      )
    })
    cleanups.push(
      () => new Promise<void>(resolve => gbServer.close(() => resolve())),
    )

    expect(
      await refreshGrowthBookFeatures({
        endpoint: `http://127.0.0.1:${gbPort}/features`,
      }),
    ).toBe(true)
    resetGrowthBook()
    // Reads back from disk cache even after in-memory reset!
    expect(getFeatureValueCachedMayBeStale('tengu_remote_flag', false)).toBe(
      true,
    )

    // 30m orphan span sweep + Perfetto Chrome Trace export
    const t0 = 1_700_000_000_000
    const orphan = startTelemetrySpan('turn', { turn: 1 }, undefined, undefined, t0)
    const fresh = startTelemetrySpan('tool', { tool: 'Read' }, undefined, undefined, t0 + 20 * 60_000)
    const swept = sweepOrphanedSpans(t0 + ORPHAN_SPAN_SWEEP_MS + 1000)
    expect(swept).toBe(1)
    const endedFresh = endTelemetrySpan(fresh.spanId, 'OK', undefined, t0 + 21 * 60_000)
    expect(endedFresh).not.toBeNull()
    const traceDoc = spansToPerfettoTrace([orphan, endedFresh!])
    expect(traceDoc.traceEvents).toHaveLength(2)
    expect(traceDoc.traceEvents[0]?.name).toBe('copilot_cli.turn')
  })

  test('Native installer enforces PID+process-name anti-reuse lock, retains latest 2 versions, and blocks malicious deep-link control characters', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'p11-native-'))
    tempDirs.push(dir)

    const paths = getNativeInstallPaths(dir)

    // Simulate live matching PID holding upgrade lock -> contention blocked
    const processes = new Map<number, string>([[4242, 'copilot-cli']])
    setProcessInspectorForTesting({
      isAlive: pid => processes.has(pid),
      getProcessCommand: pid => processes.get(pid) ?? null,
    })

    const lock1 = acquirePidUpgradeLock(paths.upgradeLockPath, {
      pid: 4242,
      processName: 'copilot',
      version: '1.0.0',
    })
    expect(lock1.acquired).toBe(true)

    const blocked = await installVersionBinary({
      version: '1.1.0',
      binaryContent: 'bin-1.1.0',
      baseDirOverride: dir,
      pid: 5555,
    })
    expect(blocked.status).toBe('locked')

    // Simulate PID reuse: PID 4242 is alive, but OS reused it for 'nginx'!
    processes.set(4242, 'nginx: master process')
    processes.set(5555, 'copilot-cli')
    const reclaimed = await installVersionBinary({
      version: '1.0.0',
      binaryContent: 'bin-1.0.0',
      baseDirOverride: dir,
      pid: 5555,
    })
    expect(reclaimed.status).toBe('installed')

    // Install 1.1.0, 1.2.0, 1.3.0 -> retains latest 2 (1.3.0, 1.2.0), plus any version locked by a running process!
    const v100Lock = lockCurrentVersion('1.0.0', dir, 5555)
    expect(v100Lock.acquired).toBe(true)

    await installVersionBinary({
      version: '1.1.0',
      binaryContent: 'bin-1.1.0',
      baseDirOverride: dir,
      pid: 5555,
    })
    await installVersionBinary({
      version: '1.2.0',
      binaryContent: 'bin-1.2.0',
      baseDirOverride: dir,
      pid: 5555,
    })
    const latestRes = await installVersionBinary({
      version: '1.3.0',
      binaryContent: 'bin-1.3.0',
      baseDirOverride: dir,
      pid: 5555,
    })
    expect(latestRes.status).toBe('installed')

    const remainingWhileLocked = (await readdir(paths.versionsDir)).sort()
    // 1.2.0 and 1.3.0 (latest 2) + 1.0.0 (actively locked) retained; 1.1.0 pruned!
    expect(remainingWhileLocked).toEqual(['1.0.0', '1.2.0', '1.3.0'])
    v100Lock.release?.()

    // Deep-link URI validation & control-character rejection
    expect(
      parseDeepLink('claude-cli://open?q=fix+bug&repo=octocat/hello-world'),
    ).toEqual({
      query: 'fix bug',
      repo: 'octocat/hello-world',
    })
    expect(() =>
      parseDeepLink('claude-cli://open?q=hello%0Acat%20/etc/passwd'),
    ).toThrow(/control characters/i)
    expect(() =>
      parseDeepLink('claude-cli://open?cwd=relative/path'),
    ).toThrow(/absolute path/i)
    expect(() =>
      parseDeepLink('claude-cli://open?repo=../../etc/passwd'),
    ).toThrow(/Invalid repo/i)
  })
})
