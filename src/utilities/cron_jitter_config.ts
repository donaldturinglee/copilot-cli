/**
 * Deterministic hash-seeded cron jitter calculation and GrowthBook-backed
 * jitter/expiry configuration for recurring and one-shot scheduled tasks.
 */

import { z } from 'zod/v4'
import { getFeatureValueCachedWithRefresh } from '../services/analytics/growthbook.js'
import { computeNextCronRun, parseCronExpression } from './cron.js'
import { lazySchema } from './lazy_schema.js'

const JITTER_CONFIG_REFRESH_MS = 60 * 1000
const HALF_HOUR_MS = 30 * 60 * 1000
const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000

export const THREE_DAYS_MS = 3 * 24 * 60 * 60 * 1000
export const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000

export type CronJitterConfig = {
  /** Recurring-task forward delay as a fraction of the interval between fires. */
  recurringFrac: number
  /** Upper bound on recurring forward delay regardless of interval length. */
  recurringCapMs: number
  /** Optional alias overriding `recurringCapMs` when supplied. */
  recurringJitterMaxMs?: number
  /** One-shot backward lead: maximum ms a task may fire early. */
  oneShotMaxMs: number
  /** Optional alias overriding `oneShotMaxMs` when supplied. */
  oneShotJitterMs?: number
  /** Minimum ms a one-shot task fires early when the minute-mod gate matches. */
  oneShotFloorMs: number
  /** Jitter fires landing on minutes where `minute % N === 0` (e.g. 30 -> :00/:30). */
  oneShotMinuteMod: number
  /** Auto-expiry window in ms for recurring tasks (`0` = unlimited). */
  recurringMaxAgeMs: number
  /** When true, disables jitter so tasks fire on exact cron boundaries. */
  exact?: boolean
}

export type CronJitterOptions = {
  exact?: boolean
  durable?: boolean
}

export const DEFAULT_CRON_JITTER_CONFIG: CronJitterConfig = {
  recurringFrac: 0.1,
  recurringCapMs: 15 * 60 * 1000,
  oneShotMaxMs: 90 * 1000,
  oneShotFloorMs: 0,
  oneShotMinuteMod: 30,
  recurringMaxAgeMs: SEVEN_DAYS_MS,
}

const cronJitterConfigSchema = lazySchema(() =>
  z
    .object({
      recurringFrac: z.number().min(0).max(1),
      recurringCapMs: z.number().int().min(0).max(HALF_HOUR_MS),
      oneShotMaxMs: z.number().int().min(0).max(HALF_HOUR_MS),
      oneShotFloorMs: z.number().int().min(0).max(HALF_HOUR_MS),
      oneShotMinuteMod: z.number().int().min(1).max(60),
      recurringMaxAgeMs: z
        .number()
        .int()
        .min(0)
        .max(THIRTY_DAYS_MS)
        .default(DEFAULT_CRON_JITTER_CONFIG.recurringMaxAgeMs),
    })
    .refine(cfg => cfg.oneShotFloorMs <= cfg.oneShotMaxMs),
)

/**
 * Merges partial jitter overrides with `DEFAULT_CRON_JITTER_CONFIG`, honoring
 * `recurringJitterMaxMs` and `oneShotJitterMs` aliases.
 */
export function resolveCronJitterConfig(
  overrides?: Partial<CronJitterConfig>,
): CronJitterConfig {
  if (!overrides) return DEFAULT_CRON_JITTER_CONFIG
  const recurringCapMs =
    overrides.recurringJitterMaxMs ??
    overrides.recurringCapMs ??
    DEFAULT_CRON_JITTER_CONFIG.recurringCapMs
  const oneShotMaxMs =
    overrides.oneShotJitterMs ??
    overrides.oneShotMaxMs ??
    DEFAULT_CRON_JITTER_CONFIG.oneShotMaxMs
  return {
    recurringFrac:
      overrides.recurringFrac ?? DEFAULT_CRON_JITTER_CONFIG.recurringFrac,
    recurringCapMs,
    ...(overrides.recurringJitterMaxMs !== undefined
      ? { recurringJitterMaxMs: overrides.recurringJitterMaxMs }
      : {}),
    oneShotMaxMs,
    ...(overrides.oneShotJitterMs !== undefined
      ? { oneShotJitterMs: overrides.oneShotJitterMs }
      : {}),
    oneShotFloorMs:
      overrides.oneShotFloorMs ?? DEFAULT_CRON_JITTER_CONFIG.oneShotFloorMs,
    oneShotMinuteMod:
      overrides.oneShotMinuteMod ?? DEFAULT_CRON_JITTER_CONFIG.oneShotMinuteMod,
    recurringMaxAgeMs:
      overrides.recurringMaxAgeMs ??
      DEFAULT_CRON_JITTER_CONFIG.recurringMaxAgeMs,
    ...(overrides.exact !== undefined ? { exact: overrides.exact } : {}),
  }
}

/**
 * Reads `tengu_kairos_cron_config` from GrowthBook with a 60s refresh TTL,
 * falling back to `DEFAULT_CRON_JITTER_CONFIG` if absent or invalid.
 */
export function getCronJitterConfig(): CronJitterConfig {
  const raw = getFeatureValueCachedWithRefresh<unknown>(
    'copilot_kairos_cron_config',
    DEFAULT_CRON_JITTER_CONFIG,
    JITTER_CONFIG_REFRESH_MS,
  )
  const parsed = cronJitterConfigSchema().safeParse(raw)
  return parsed.success ? parsed.data : DEFAULT_CRON_JITTER_CONFIG
}

/**
 * Computes a deterministic `[0, 1)` fraction from `seed`.
 * Uses direct 32-bit hex decoding for standard 8-hex-char UUID slices and
 * deterministic 32-bit FNV-1a hashing for arbitrary string identifiers.
 */
export function computeJitterFraction(seed: string): number {
  if (!seed) return 0
  if (/^[0-9a-fA-F]{8}/.test(seed)) {
    const frac = parseInt(seed.slice(0, 8), 16) / 0x1_0000_0000
    return Number.isFinite(frac) ? frac : 0
  }
  let hash = 0x811c9dc5
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0) / 0x1_0000_0000
}

/**
 * Computes the next unjittered fire timestamp in epoch ms strictly after `fromMs`.
 */
export function nextCronRunMs(cron: string, fromMs: number): number | null {
  const fields = parseCronExpression(cron)
  if (!fields) return null
  const next = computeNextCronRun(fields, new Date(fromMs))
  return next ? next.getTime() : null
}

/**
 * Computes deterministic forward jitter delay (ms) for a recurring task given
 * the interval `intervalMs` between consecutive fires.
 */
export function computeRecurringJitterMs(
  intervalMs: number,
  taskId: string,
  cfg?: Partial<CronJitterConfig>,
  options?: CronJitterOptions,
): number {
  const resolved = resolveCronJitterConfig(cfg)
  if (options?.exact || resolved.exact || intervalMs <= 0) {
    return 0
  }
  const frac = computeJitterFraction(taskId)
  return Math.min(
    frac * resolved.recurringFrac * intervalMs,
    resolved.recurringCapMs,
  )
}

/**
 * Computes deterministic backward lead time (ms) for a one-shot task landing
 * on a hot minute mark (`minute % oneShotMinuteMod === 0`).
 */
export function computeOneShotJitterLeadMs(
  targetFireMs: number,
  taskId: string,
  cfg?: Partial<CronJitterConfig>,
  options?: CronJitterOptions,
): number {
  const resolved = resolveCronJitterConfig(cfg)
  if (options?.exact || resolved.exact) {
    return 0
  }
  if (new Date(targetFireMs).getMinutes() % resolved.oneShotMinuteMod !== 0) {
    return 0
  }
  const frac = computeJitterFraction(taskId)
  const span = Math.max(0, resolved.oneShotMaxMs - resolved.oneShotFloorMs)
  return resolved.oneShotFloorMs + frac * span
}

/**
 * Next fire timestamp in epoch ms for a recurring task, plus deterministic
 * forward jitter bounded by `recurringCapMs` (`recurringJitterMaxMs`).
 */
export function jitteredNextCronRunMs(
  cron: string,
  fromMs: number,
  taskId: string,
  cfg?: Partial<CronJitterConfig>,
  options?: CronJitterOptions,
): number | null {
  const t1 = nextCronRunMs(cron, fromMs)
  if (t1 === null) return null
  const resolved = resolveCronJitterConfig(cfg)
  if (options?.exact || resolved.exact) return t1
  const t2 = nextCronRunMs(cron, t1)
  if (t2 === null) return t1
  const jitter = computeRecurringJitterMs(t2 - t1, taskId, resolved, options)
  return t1 + jitter
}

/**
 * Next fire timestamp in epoch ms for a one-shot task, minus deterministic
 * early lead time when landing on a `oneShotMinuteMod` boundary (clamped to `fromMs`).
 */
export function oneShotJitteredNextCronRunMs(
  cron: string,
  fromMs: number,
  taskId: string,
  cfg?: Partial<CronJitterConfig>,
  options?: CronJitterOptions,
): number | null {
  const t1 = nextCronRunMs(cron, fromMs)
  if (t1 === null) return null
  const lead = computeOneShotJitterLeadMs(t1, taskId, cfg, options)
  if (lead <= 0) return t1
  return Math.max(t1 - lead, fromMs)
}

/**
 * Returns true when a non-permanent recurring task has exceeded `maxAgeMs`
 * since creation (`maxAgeMs === 0` disables auto-expiry).
 */
export function isRecurringTaskAged(
  task: { recurring?: boolean; permanent?: boolean; createdAt: number },
  nowMs: number,
  maxAgeMs: number = DEFAULT_CRON_JITTER_CONFIG.recurringMaxAgeMs,
): boolean {
  if (maxAgeMs <= 0) return false
  return Boolean(
    task.recurring && !task.permanent && nowMs - task.createdAt >= maxAgeMs,
  )
}
