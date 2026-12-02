import { mkdir, writeFile } from 'fs/promises'
import { dirname } from 'path'
import { logForDebugging } from './debug.js'
import { isEnvTruthy } from './env_utils.js'
import { formatMs, getPerformance } from './profiler_base.js'

const HEADLESS_PROFILE_ENABLED = isEnvTruthy(
  process.env.COPILOT_CLI_PROFILE_HEADLESS,
)

let turnOriginMs = 0
let checkpoints: Array<{ name: string; offsetMs: number }> = []

export type HeadlessProfileSample = {
  label: string
  timestampMs: number
  rssBytes: number
  heapUsedBytes: number
}

const samples: HeadlessProfileSample[] = []

export function headlessProfilerStartTurn(): void {
  if (!HEADLESS_PROFILE_ENABLED) return
  turnOriginMs = getPerformance().now()
  checkpoints = [{ name: 'turn_start', offsetMs: 0 }]
}

export function headlessProfilerCheckpoint(name: string): void {
  if (!HEADLESS_PROFILE_ENABLED || turnOriginMs === 0) return
  checkpoints.push({
    name,
    offsetMs: getPerformance().now() - turnOriginMs,
  })
}

export function logHeadlessProfilerTurn(): void {
  if (!HEADLESS_PROFILE_ENABLED || checkpoints.length === 0) return
  const summary = checkpoints
    .map(cp => `${cp.name}=${formatMs(cp.offsetMs)}`)
    .join(' ')
  logForDebugging(`[headless-profile] ${summary}`)
  checkpoints = []
  turnOriginMs = 0
}

export function recordHeadlessProfileSample(label: string): void {
  const mem = process.memoryUsage()
  samples.push({
    label,
    timestampMs: Date.now(),
    rssBytes: mem.rss,
    heapUsedBytes: mem.heapUsed,
  })
}

export function getHeadlessProfileSamples(): readonly HeadlessProfileSample[] {
  return samples
}

export async function writeHeadlessProfileReport(
  outputPath: string,
): Promise<void> {
  await mkdir(dirname(outputPath), { recursive: true })
  await writeFile(outputPath, JSON.stringify(samples, null, 2) + '\n', 'utf8')
}

export function clearHeadlessProfileSamples(): void {
  samples.length = 0
}
