import { runCleanupFunctions } from './cleanup_registry.js'
import { shutdownDatadog } from '../services/analytics/datadog.js'

export async function flushAndRunAllCleanups(): Promise<void> {
  await Promise.allSettled([
    runCleanupFunctions(),
    shutdownDatadog(),
  ])
}
