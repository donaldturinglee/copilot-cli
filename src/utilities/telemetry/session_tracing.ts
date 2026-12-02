import { randomBytes } from 'crypto'

export type ActiveTraceSpan = {
  traceId: string
  spanId: string
  parentSpanId?: string
  name: string
  startTimeUnixNano: bigint
  startTimeMs: number
  endTimeUnixNano?: bigint
  attributes: Record<string, string | number | boolean>
  status: 'UNSET' | 'OK' | 'ERROR'
}

/**
 * 30-minute orphan span threshold (`ROADMAP.md` Step 11.2).
 */
export const ORPHAN_SPAN_SWEEP_MS = 30 * 60 * 1000

const activeSpans = new Map<string, ActiveTraceSpan>()
const completedSpans: ActiveTraceSpan[] = []
let sweepTimer: ReturnType<typeof setInterval> | null = null
let onSpanEndedHook: ((span: ActiveTraceSpan) => void) | null = null

function randomHex(bytes: number): string {
  return randomBytes(bytes).toString('hex')
}

export function setOnSpanEndedListener(
  fn: ((span: ActiveTraceSpan) => void) | null,
): void {
  onSpanEndedHook = fn
}

export function startTelemetrySpan(
  rawName: string,
  attributes: Record<string, string | number | boolean> = {},
  parentSpanId?: string,
  traceIdOverride?: string,
  nowMs: number = Date.now(),
): ActiveTraceSpan {
  const name = rawName.startsWith('copilot_cli.')
    ? rawName
    : `copilot_cli.${rawName}`
  const parent = parentSpanId ? activeSpans.get(parentSpanId) : undefined
  const span: ActiveTraceSpan = {
    traceId: traceIdOverride ?? parent?.traceId ?? randomHex(16),
    spanId: randomHex(8),
    ...(parentSpanId ? { parentSpanId } : {}),
    name,
    startTimeMs: nowMs,
    startTimeUnixNano: BigInt(nowMs) * 1_000_000n,
    attributes: { ...attributes },
    status: 'UNSET',
  }
  activeSpans.set(span.spanId, span)
  return span
}

export function endTelemetrySpan(
  spanId: string,
  status: 'OK' | 'ERROR' = 'OK',
  extraAttributes?: Record<string, string | number | boolean>,
  nowMs: number = Date.now(),
): ActiveTraceSpan | null {
  const span = activeSpans.get(spanId)
  if (!span) return null
  activeSpans.delete(spanId)
  if (extraAttributes) {
    Object.assign(span.attributes, extraAttributes)
  }
  span.status = status
  span.endTimeUnixNano = BigInt(nowMs) * 1_000_000n
  completedSpans.push(span)
  if (completedSpans.length > 5_000) {
    completedSpans.shift()
  }
  onSpanEndedHook?.(span)
  return span
}

/**
 * Sweeps active spans older than `maxAgeMs` (default 30 minutes) so leaked or
 * crashed tool/hook spans never accumulate unboundedly.
 */
export function sweepOrphanedSpans(
  nowMs: number = Date.now(),
  maxAgeMs: number = ORPHAN_SPAN_SWEEP_MS,
): number {
  let swept = 0
  for (const [spanId, span] of activeSpans) {
    if (nowMs - span.startTimeMs >= maxAgeMs) {
      endTelemetrySpan(
        spanId,
        'ERROR',
        { 'copilot_cli.orphaned': true },
        nowMs,
      )
      swept += 1
    }
  }
  return swept
}

export function startOrphanSpanSweepTimer(
  intervalMs: number = 5 * 60 * 1000,
): void {
  stopOrphanSpanSweepTimer()
  sweepTimer = setInterval(() => {
    sweepOrphanedSpans()
  }, intervalMs)
  sweepTimer.unref?.()
}

export function stopOrphanSpanSweepTimer(): void {
  if (sweepTimer) {
    clearInterval(sweepTimer)
    sweepTimer = null
  }
}

export function drainCompletedSpans(): ActiveTraceSpan[] {
  return completedSpans.splice(0)
}

export function getActiveSpanCount(): number {
  return activeSpans.size
}

export function resetSessionTracingForTesting(): void {
  stopOrphanSpanSweepTimer()
  activeSpans.clear()
  completedSpans.length = 0
  onSpanEndedHook = null
}
