import { logForDiagnosticsNoPII } from '../utilities/diag_logs.js'
import { logEvent } from './analytics/index.js'

export function trackDiagnosticMilestone(
  milestone: string,
  durationMs?: number,
): void {
  logForDiagnosticsNoPII('info', milestone, {
    ...(durationMs !== undefined ? { duration_ms: durationMs } : {}),
  })
  logEvent('copilot_diagnostic_milestone', {
    ...(durationMs !== undefined ? { duration_ms: durationMs } : {}),
  })
}
