import { logEvent } from '../services/analytics/index.js'
import { logForDiagnosticsNoPII } from './diag_logs.js'

export function logUnaryOperation(
  operation: string,
  durationMs: number,
  ok: boolean,
): void {
  logForDiagnosticsNoPII('info', `unary_${operation}`, {
    duration_ms: durationMs,
    ok,
  })
  logEvent('copilot_unary_operation', {
    duration_ms: durationMs,
    ok,
  })
}
