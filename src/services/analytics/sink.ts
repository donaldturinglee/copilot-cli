import { trackDatadogEvent } from './datadog.js'
import { getFeatureValueCachedMayBeStale } from './growthbook.js'
import { attachAnalyticsSink, stripProtoFields } from './index.js'
import { isSinkKilled } from './sink_killswitch.js'

type LogEventMetadata = { [key: string]: boolean | number | undefined }

const DATADOG_GATE_NAME = 'copilot_log_datadog_events'

let isDatadogGateEnabled: boolean | undefined = undefined
const sampleRates = new Map<string, number>()

export function setEventSampleRate(eventName: string, rate: number): void {
  sampleRates.set(eventName, Math.max(0, Math.min(1, rate)))
}

export function clearEventSampleRatesForTesting(): void {
  sampleRates.clear()
}

export function shouldSampleEvent(
  eventName: string,
  rng: () => number = Math.random,
): number | null {
  const rate = sampleRates.get(eventName)
  if (rate === undefined || rate >= 1) return null
  if (rate <= 0) return 0
  return rng() < rate ? rate : 0
}

function shouldTrackDatadog(): boolean {
  if (isSinkKilled('datadog')) {
    return false
  }
  if (isDatadogGateEnabled !== undefined) {
    return isDatadogGateEnabled
  }
  return getFeatureValueCachedMayBeStale(DATADOG_GATE_NAME, false)
}

function logEventImpl(eventName: string, metadata: LogEventMetadata): void {
  const sampleResult = shouldSampleEvent(eventName)
  if (sampleResult === 0) {
    return
  }

  const metadataWithSampleRate: LogEventMetadata =
    sampleResult !== null
      ? { ...metadata, sample_rate: sampleResult }
      : metadata

  if (shouldTrackDatadog()) {
    void trackDatadogEvent(eventName, stripProtoFields(metadataWithSampleRate))
  }
}

function logEventAsyncImpl(
  eventName: string,
  metadata: LogEventMetadata,
): Promise<void> {
  logEventImpl(eventName, metadata)
  return Promise.resolve()
}

export function initializeAnalyticsGates(forceDatadog?: boolean): void {
  isDatadogGateEnabled =
    forceDatadog ?? getFeatureValueCachedMayBeStale(DATADOG_GATE_NAME, false)
}

export function initializeAnalyticsSink(): void {
  attachAnalyticsSink({
    logEvent: logEventImpl,
    logEventAsync: logEventAsyncImpl,
  })
}

export function _resetAnalyticsSinkGateForTesting(): void {
  isDatadogGateEnabled = undefined
  sampleRates.clear()
}
