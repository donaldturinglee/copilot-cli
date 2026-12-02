import axios, { type AxiosInstance } from 'axios'
import { getSessionId } from '../../bootstrap/state.js'
import { getOauthConfig } from '../../constants/oauth.js'
import { getClaudeCodeUserAgent } from '../../utilities/user_agent.js'
import { stripProtoFields } from './index.js'
import { isSinkKilled } from './sink_killswitch.js'

export type FirstPartyAnalyticsEvent = {
  event_name: string
  session_id: string
  timestamp: string
  metadata: Record<string, boolean | number | undefined>
  proto_fields?: Record<string, boolean | number | undefined>
}

const MAX_BATCH_SIZE = 100
const FLUSH_INTERVAL_MS = 10_000

let batchBuffer: FirstPartyAnalyticsEvent[] = []
let flushTimer: ReturnType<typeof setInterval> | null = null
const sampleRates = new Map<string, number>()
let customExporter:
  | ((batch: FirstPartyAnalyticsEvent[]) => Promise<void> | void)
  | null = null

export function setEventSampleRate(eventName: string, rate: number): void {
  sampleRates.set(eventName, Math.max(0, Math.min(1, rate)))
}

export function clearEventSampleRatesForTesting(): void {
  sampleRates.clear()
}

/**
 * Returns `null` when unsampled (100% logged), `0` when dropped by sampling,
 * or `(0, 1]` sample rate when selected.
 */
export function shouldSampleEvent(
  eventName: string,
  rng: () => number = Math.random,
): number | null {
  const rate = sampleRates.get(eventName)
  if (rate === undefined || rate >= 1) return null
  if (rate <= 0) return 0
  return rng() < rate ? rate : 0
}

export function set1PEventExporterForTesting(
  exporter: ((batch: FirstPartyAnalyticsEvent[]) => Promise<void> | void) | null,
): void {
  customExporter = exporter
}

export function getPending1PEventCount(): number {
  return batchBuffer.length
}

export function logEventTo1P(
  eventName: string,
  metadata: Record<string, boolean | number | undefined>,
): void {
  if (isSinkKilled('firstParty')) return

  const protoFields: Record<string, boolean | number | undefined> = {}
  for (const [k, v] of Object.entries(metadata)) {
    if (k.startsWith('_PROTO_')) {
      protoFields[k.slice('_PROTO_'.length)] = v
    }
  }

  batchBuffer.push({
    event_name: eventName,
    session_id: getSessionId(),
    timestamp: new Date().toISOString(),
    metadata: stripProtoFields(metadata),
    ...(Object.keys(protoFields).length > 0 ? { proto_fields: protoFields } : {}),
  })

  if (batchBuffer.length >= MAX_BATCH_SIZE) {
    void flush1PEvents()
  } else if (!flushTimer && !customExporter) {
    flushTimer = setInterval(() => {
      void flush1PEvents()
    }, FLUSH_INTERVAL_MS)
    flushTimer.unref?.()
  }
}

export async function flush1PEvents(options?: {
  baseUrl?: string
  httpClient?: AxiosInstance
}): Promise<number> {
  if (batchBuffer.length === 0) return 0
  const batch = batchBuffer.splice(0)

  if (customExporter) {
    await customExporter(batch)
    return batch.length
  }

  const endpoint =
    process.env.COPILOT_CLI_1P_EVENTS_URL ??
    `${(options?.baseUrl ?? getOauthConfig().BASE_API_URL).replace(/\/+$/, '')}/api/event_logging/batch`

  try {
    await (options?.httpClient ?? axios).post(
      endpoint,
      { events: batch },
      {
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': getClaudeCodeUserAgent(),
        },
        timeout: 5_000,
        validateStatus: () => true,
      },
    )
    return batch.length
  } catch {
    return 0
  }
}

export async function shutdown1PEventLogging(): Promise<void> {
  if (flushTimer) {
    clearInterval(flushTimer)
    flushTimer = null
  }
  await flush1PEvents()
}

export function _reset1PEventLoggerForTesting(): void {
  if (flushTimer) {
    clearInterval(flushTimer)
    flushTimer = null
  }
  batchBuffer = []
  customExporter = null
  sampleRates.clear()
}
