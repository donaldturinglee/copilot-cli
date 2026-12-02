import {
  initializeAnalyticsGates,
  initializeAnalyticsSink,
} from '../services/analytics/sink.js'
import { initializeErrorLogSink } from './error_log_sink.js'

let sinksInitialized = false

export function initializeAllSinks(): void {
  if (sinksInitialized) return
  sinksInitialized = true
  initializeAnalyticsGates()
  initializeAnalyticsSink()
  initializeErrorLogSink()
}

export function resetSinksForTesting(): void {
  sinksInitialized = false
}
