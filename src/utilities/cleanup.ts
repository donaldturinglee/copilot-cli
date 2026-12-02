import { runCleanupFunctions } from './cleanup_registry.js'
import { shutdown1PEventLogging } from '../services/analytics/first_party_event_logger.js'
import { shutdownDatadog } from '../services/analytics/datadog.js'

export async function flushAndRunAllCleanups(): Promise<void> {
  await Promise.allSettled([
    runCleanupFunctions(),
    shutdown1PEventLogging(),
    shutdownDatadog(),
  ])
}
