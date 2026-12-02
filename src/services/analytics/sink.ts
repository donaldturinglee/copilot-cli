import { trackDatadogEvent } from './datadog.js'
import { logEventTo1P, shouldSampleEvent } from './first_party_event_logger.js'
import { getFeatureValueCachedMayBeStale } from './growthbook.js'
import { attachAnalyticsSink, stripProtoFields } from './index.js'
import { isSinkKilled } from './sink_killswitch.js'

type LogEventMetadata = { [key: string]: boolean | number | undefined }

const DATADOG_GATE_NAME = 'tengu_log_datadog_events'

let isDatadogGateEnabled: boolean | undefined = undefined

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

  logEventTo1P(eventName, metadataWithSampleRate)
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
}
