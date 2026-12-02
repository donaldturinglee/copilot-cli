/**
 * 100ms punch-through exemption window (`ROADMAP.md` Step 12.3): when the agent
 * itself synthesizes an `Escape` keystroke (e.g. closing a modal in the target
 * app), observed `Esc` events within 100ms are exempted from triggering the
 * user's emergency Computer Use abort hotkey.
 */
export const SYNTHETIC_ESCAPE_EXEMPTION_MS = 100

export class EscapeEmergencyAbortMonitor {
  private lastSyntheticEscapeAtMs: number | null = null
  private aborted = false
  private readonly onEmergencyAbort: () => void
  private readonly exemptionWindowMs: number

  constructor(options: {
    onEmergencyAbort: () => void
    exemptionWindowMs?: number
  }) {
    this.onEmergencyAbort = options.onEmergencyAbort
    this.exemptionWindowMs =
      options.exemptionWindowMs ?? SYNTHETIC_ESCAPE_EXEMPTION_MS
  }

  recordSyntheticEscapeSent(nowMs: number = Date.now()): void {
    this.lastSyntheticEscapeAtMs = nowMs
  }

  /**
   * Processes an observed system-wide `Esc` key press. Returns `true` if
   * emergency abort fired, or `false` if exempted as the agent's own synthetic
   * `Esc` within the 100ms punch-through window.
   */
  handleObservedEscape(nowMs: number = Date.now()): boolean {
    if (
      this.lastSyntheticEscapeAtMs !== null &&
      nowMs - this.lastSyntheticEscapeAtMs >= 0 &&
      nowMs - this.lastSyntheticEscapeAtMs <= this.exemptionWindowMs
    ) {
      // Consume single synthetic exemption
      this.lastSyntheticEscapeAtMs = null
      return false
    }

    if (!this.aborted) {
      this.aborted = true
      this.onEmergencyAbort()
    }
    return true
  }

  get isAborted(): boolean {
    return this.aborted
  }

  reset(): void {
    this.aborted = false
    this.lastSyntheticEscapeAtMs = null
  }
}
