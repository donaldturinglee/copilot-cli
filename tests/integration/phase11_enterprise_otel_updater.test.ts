import { afterEach, describe, expect, test } from 'bun:test'
import * as http from 'http'
import type { AddressInfo } from 'net'
import {
  getEventLogger,
  getSessionCounter,
} from '../../src/bootstrap/state.js'
import {
  initializeTelemetryAfterTrust,
  resetInitStateForTesting,
} from '../../src/entrypoints/init.js'
import { resetKilledSinksForTesting } from '../../src/services/analytics/sink_killswitch.js'
import {
  configureOtlpCollectorForTesting,
  flushOtlpSignals,
  isTelemetryTrustActivated,
  resetOpenTelemetryForTesting,
  traceHookExecution,
  traceToolExecution,
  traceTurnExecution,
} from '../../src/utilities/telemetry/instrumentation.js'
import { resetSessionTracingForTesting } from '../../src/utilities/telemetry/session_tracing.js'

describe('Phase 11 Integration: Local OTLP Collector End-to-End Spans/Metrics/Logs & Zero Pre-Trust Egress', () => {
  const cleanups: Array<() => Promise<void>> = []

  afterEach(async () => {
    resetOpenTelemetryForTesting()
    resetSessionTracingForTesting()
    resetKilledSinksForTesting()
    resetInitStateForTesting()
    while (cleanups.length > 0) {
      const fn = cleanups.pop()
      if (fn) await fn().catch(() => {})
    }
  })

  test('emits zero OTLP requests before workspace trust, then exports turn/tool/hook spans, session metrics, and logs post-trust', async () => {
    const receivedTraces: Array<Record<string, unknown>> = []
    const receivedMetrics: Array<Record<string, unknown>> = []
    const receivedLogs: Array<Record<string, unknown>> = []

    const collector = http.createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const c of req) {
        chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c))
      }
      const body = JSON.parse(
        Buffer.concat(chunks).toString('utf8'),
      ) as Record<string, unknown>
      if (req.url === '/v1/traces') receivedTraces.push(body)
      if (req.url === '/v1/metrics') receivedMetrics.push(body)
      if (req.url === '/v1/logs') receivedLogs.push(body)
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end('{}')
    })

    const port = await new Promise<number>(resolve => {
      collector.listen(0, '127.0.0.1', () =>
        resolve((collector.address() as AddressInfo).port),
      )
    })
    cleanups.push(
      () => new Promise<void>(resolve => collector.close(() => resolve())),
    )

    configureOtlpCollectorForTesting({
      endpoint: `http://127.0.0.1:${port}`,
    })

    // 1. Pre-trust execution MUST produce ZERO OTLP network egress
    expect(isTelemetryTrustActivated()).toBe(false)
    await traceTurnExecution({ turn: 0 }, async turnSpanId => {
      await traceToolExecution('Read', turnSpanId, async () => 'pre-trust')
    })
    const preTrustFlush = await flushOtlpSignals()
    expect(preTrustFlush).toEqual({ spansSent: 0, metricsSent: 0, logsSent: 0 })
    expect(receivedTraces).toHaveLength(0)
    expect(receivedMetrics).toHaveLength(0)
    expect(receivedLogs).toHaveLength(0)

    // 2. Activate workspace trust -> lazy OTel initialization + session counter increment
    initializeTelemetryAfterTrust()
    await new Promise(r => setTimeout(r, 20))
    expect(isTelemetryTrustActivated()).toBe(true)
    expect(getSessionCounter()).not.toBeNull()

    await traceTurnExecution({ 'copilot_cli.turn_index': 1 }, async turnSpanId => {
      await traceHookExecution('PreToolUse', turnSpanId, async () => {})
      await traceToolExecution('Edit', turnSpanId, async () => 'edited')
    })
    getEventLogger()?.emit({
      body: 'turn_completed',
      severityText: 'INFO',
      attributes: { ok: true },
    })

    const postTrustFlush = await flushOtlpSignals()
    expect(postTrustFlush.spansSent).toBe(3)
    expect(postTrustFlush.metricsSent).toBeGreaterThanOrEqual(1)
    expect(postTrustFlush.logsSent).toBe(1)

    expect(receivedTraces).toHaveLength(1)
    expect(receivedMetrics).toHaveLength(1)
    expect(receivedLogs).toHaveLength(1)

    const traceJson = JSON.stringify(receivedTraces[0])
    expect(traceJson).toContain('copilot_cli.turn')
    expect(traceJson).toContain('copilot_cli.hook')
    expect(traceJson).toContain('copilot_cli.tool')

    const metricJson = JSON.stringify(receivedMetrics[0])
    expect(metricJson).toContain('copilot_cli.session.count')
  })
})
