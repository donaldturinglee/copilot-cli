import axios, { type AxiosInstance } from 'axios'
import {
  setEventLogger,
  setLoggerProvider,
  setMeter,
  setMeterProvider,
  setTracerProvider,
} from '../../bootstrap/state.js'
import { registerInitHooks } from '../../entrypoints/init.js'
import { isSinkKilled } from '../../services/analytics/sink_killswitch.js'
import type {
  OtelAttributes,
  OtelLogRecord,
  OtelMeter,
  OtelMetricOptions,
} from '../../types/forward.js'
import { registerCleanup } from '../cleanup_registry.js'
import { isEnvTruthy } from '../env_utils.js'
import { getStandardTelemetryAttributes } from '../telemetry_attributes.js'
import {
  type ActiveTraceSpan,
  drainCompletedSpans,
  endTelemetrySpan,
  setOnSpanEndedListener,
  startOrphanSpanSweepTimer,
  startTelemetrySpan,
  stopOrphanSpanSweepTimer,
} from './session_tracing.js'

export type OtlpMetricSample = {
  name: string
  description?: string
  unit?: string
  value: number
  attributes: OtelAttributes
  timeUnixNano: string
}

export type OtlpLogSample = {
  body: string
  severityText: string
  severityNumber: number
  attributes: OtelAttributes
  timeUnixNano: string
}

let trustActivated = false
let otlpEndpointOverride: string | null = null
let httpClientOverride: AxiosInstance | null = null
const metricSamples: OtlpMetricSample[] = []
const logSamples: OtlpLogSample[] = []

export function parseExporterTypes(value: string | undefined): string[] {
  return (value ?? '')
    .trim()
    .split(',')
    .map(s => s.trim())
    .filter(s => Boolean(s) && s !== 'none')
}

export function isOpenTelemetryEnabled(): boolean {
  if (isSinkKilled('otel')) return false
  if (isEnvTruthy(process.env.CLAUDE_CODE_ENABLE_TELEMETRY)) return true
  if (isEnvTruthy(process.env.COPILOT_CLI_ENABLE_TELEMETRY)) return true
  if (otlpEndpointOverride) return true
  return Boolean(process.env.OTEL_EXPORTER_OTLP_ENDPOINT)
}

export function isTelemetryTrustActivated(): boolean {
  return trustActivated
}

export function configureOtlpCollectorForTesting(options: {
  endpoint: string | null
  httpClient?: AxiosInstance | null
}): void {
  otlpEndpointOverride = options.endpoint
  httpClientOverride = options.httpClient ?? null
}

function resolveOtlpBaseEndpoint(): string | null {
  const raw =
    otlpEndpointOverride ?? process.env.OTEL_EXPORTER_OTLP_ENDPOINT ?? ''
  return raw.trim() ? raw.trim().replace(/\/+$/, '') : null
}

function toOtlpKeyValues(
  attrs: Record<string, unknown>,
): Array<{ key: string; value: Record<string, unknown> }> {
  const out: Array<{ key: string; value: Record<string, unknown> }> = []
  for (const [key, val] of Object.entries(attrs)) {
    if (val === undefined || val === null) continue
    if (typeof val === 'string') {
      out.push({ key, value: { stringValue: val } })
    } else if (typeof val === 'boolean') {
      out.push({ key, value: { boolValue: val } })
    } else if (typeof val === 'number') {
      out.push({
        key,
        value: Number.isInteger(val) ? { intValue: val } : { doubleValue: val },
      })
    }
  }
  return out
}

export async function flushOtlpSignals(): Promise<{
  spansSent: number
  metricsSent: number
  logsSent: number
}> {
  // Zero pre-trust egress invariant: never transmit before initializeTelemetryAfterTrust()
  if (!trustActivated || !isOpenTelemetryEnabled()) {
    return { spansSent: 0, metricsSent: 0, logsSent: 0 }
  }

  const base = resolveOtlpBaseEndpoint()
  if (!base) {
    return { spansSent: 0, metricsSent: 0, logsSent: 0 }
  }

  const client = httpClientOverride ?? axios
  const resourceAttrs = toOtlpKeyValues(getStandardTelemetryAttributes())

  const spans: ActiveTraceSpan[] = drainCompletedSpans()
  const metrics = metricSamples.splice(0)
  const logs = logSamples.splice(0)

  let spansSent = 0
  let metricsSent = 0
  let logsSent = 0

  if (spans.length > 0) {
    const payload = {
      resourceSpans: [
        {
          resource: { attributes: resourceAttrs },
          scopeSpans: [
            {
              scope: { name: 'copilot-cli' },
              spans: spans.map(s => ({
                traceId: s.traceId,
                spanId: s.spanId,
                ...(s.parentSpanId ? { parentSpanId: s.parentSpanId } : {}),
                name: s.name,
                startTimeUnixNano: s.startTimeUnixNano.toString(),
                endTimeUnixNano: (
                  s.endTimeUnixNano ?? s.startTimeUnixNano
                ).toString(),
                attributes: toOtlpKeyValues(s.attributes),
                status: { code: s.status === 'ERROR' ? 2 : 1 },
              })),
            },
          ],
        },
      ],
    }
    const resp = await client.post(`${base}/v1/traces`, payload, {
      headers: { 'Content-Type': 'application/json' },
      timeout: 5_000,
      validateStatus: () => true,
    })
    if (resp.status >= 200 && resp.status < 300) {
      spansSent = spans.length
    }
  }

  if (metrics.length > 0) {
    const payload = {
      resourceMetrics: [
        {
          resource: { attributes: resourceAttrs },
          scopeMetrics: [
            {
              scope: { name: 'copilot-cli' },
              metrics: metrics.map(m => ({
                name: m.name,
                description: m.description ?? '',
                unit: m.unit ?? '',
                sum: {
                  isMonotonic: true,
                  aggregationTemporality: 1,
                  dataPoints: [
                    {
                      timeUnixNano: m.timeUnixNano,
                      asDouble: m.value,
                      attributes: toOtlpKeyValues(m.attributes),
                    },
                  ],
                },
              })),
            },
          ],
        },
      ],
    }
    const resp = await client.post(`${base}/v1/metrics`, payload, {
      headers: { 'Content-Type': 'application/json' },
      timeout: 5_000,
      validateStatus: () => true,
    })
    if (resp.status >= 200 && resp.status < 300) {
      metricsSent = metrics.length
    }
  }

  if (logs.length > 0) {
    const payload = {
      resourceLogs: [
        {
          resource: { attributes: resourceAttrs },
          scopeLogs: [
            {
              scope: { name: 'copilot-cli' },
              logRecords: logs.map(l => ({
                timeUnixNano: l.timeUnixNano,
                severityText: l.severityText,
                severityNumber: l.severityNumber,
                body: { stringValue: l.body },
                attributes: toOtlpKeyValues(l.attributes),
              })),
            },
          ],
        },
      ],
    }
    const resp = await client.post(`${base}/v1/logs`, payload, {
      headers: { 'Content-Type': 'application/json' },
      timeout: 5_000,
      validateStatus: () => true,
    })
    if (resp.status >= 200 && resp.status < 300) {
      logsSent = logs.length
    }
  }

  return { spansSent, metricsSent, logsSent }
}

/**
 * Post-trust lazy OpenTelemetry initializer wired into `initializeTelemetryAfterTrust()`.
 * Zero OTLP network egress occurs prior to workspace trust acceptance.
 */
export async function initializeOpenTelemetry(): Promise<void> {
  if (!isOpenTelemetryEnabled()) {
    return
  }
  trustActivated = true
  startOrphanSpanSweepTimer()

  const createCounter = (name: string, options?: OtelMetricOptions) => ({
    add(value: number, attributes?: OtelAttributes) {
      if (!trustActivated) return
      metricSamples.push({
        name,
        description: options?.description,
        unit: options?.unit,
        value,
        attributes: { ...(attributes ?? {}) },
        timeUnixNano: (BigInt(Date.now()) * 1_000_000n).toString(),
      })
    },
  })

  const meter: OtelMeter = {
    createCounter,
  }

  setMeter(meter, createCounter)

  setEventLogger({
    emit(record: OtelLogRecord) {
      if (!trustActivated) return
      logSamples.push({
        body: record.body ?? '',
        severityText: record.severityText ?? 'INFO',
        severityNumber: record.severityNumber ?? 9,
        attributes: { ...(record.attributes ?? {}) },
        timeUnixNano: (BigInt(Date.now()) * 1_000_000n).toString(),
      })
    },
  })

  const providerFlush = async (): Promise<void> => {
    await flushOtlpSignals()
  }
  const providerShutdown = async (): Promise<void> => {
    await flushOtlpSignals()
    stopOrphanSpanSweepTimer()
  }

  setTracerProvider({ forceFlush: providerFlush, shutdown: providerShutdown })
  setMeterProvider({ forceFlush: providerFlush, shutdown: providerShutdown })
  setLoggerProvider({ forceFlush: providerFlush, shutdown: providerShutdown })
  setOnSpanEndedListener(() => {})

  registerCleanup(providerShutdown)
}

export async function traceTurnExecution<T>(
  turnAttributes: Record<string, string | number | boolean>,
  fn: (turnSpanId: string) => Promise<T>,
): Promise<T> {
  if (!trustActivated) {
    return fn('')
  }
  const span = startTelemetrySpan('copilot_cli.turn', turnAttributes)
  try {
    const res = await fn(span.spanId)
    endTelemetrySpan(span.spanId, 'OK')
    return res
  } catch (err) {
    endTelemetrySpan(span.spanId, 'ERROR', {
      'error.message': err instanceof Error ? err.message : String(err),
    })
    throw err
  }
}

export async function traceToolExecution<T>(
  toolName: string,
  parentTurnSpanId: string | undefined,
  fn: () => Promise<T>,
): Promise<T> {
  if (!trustActivated) {
    return fn()
  }
  const span = startTelemetrySpan(
    'copilot_cli.tool',
    { 'copilot_cli.tool.name': toolName },
    parentTurnSpanId || undefined,
  )
  try {
    const res = await fn()
    endTelemetrySpan(span.spanId, 'OK')
    return res
  } catch (err) {
    endTelemetrySpan(span.spanId, 'ERROR')
    throw err
  }
}

export async function traceHookExecution<T>(
  hookEvent: string,
  parentSpanId: string | undefined,
  fn: () => Promise<T>,
): Promise<T> {
  if (!trustActivated) {
    return fn()
  }
  const span = startTelemetrySpan(
    'copilot_cli.hook',
    { 'copilot_cli.hook.event': hookEvent },
    parentSpanId || undefined,
  )
  try {
    const res = await fn()
    endTelemetrySpan(span.spanId, 'OK')
    return res
  } catch (err) {
    endTelemetrySpan(span.spanId, 'ERROR')
    throw err
  }
}

export function resetOpenTelemetryForTesting(): void {
  trustActivated = false
  otlpEndpointOverride = null
  httpClientOverride = null
  metricSamples.length = 0
  logSamples.length = 0
  stopOrphanSpanSweepTimer()
  setTracerProvider(null)
  setMeterProvider(null)
  setLoggerProvider(null)
  setEventLogger(null)
}

registerInitHooks({
  onTelemetryInitialize: initializeOpenTelemetry,
})
