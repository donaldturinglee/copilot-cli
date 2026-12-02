/**
 * Queues live messages while an initial history flush is in progress so live
 * messages never interleave ahead of historical transcript entries.
 */
export class FlushGate<T> {
  private isActive = false
  private pendingItems: T[] = []

  get active(): boolean {
    return this.isActive
  }

  get pendingCount(): number {
    return this.pendingItems.length
  }

  /** Begin gating. Subsequent `enqueue()` calls buffer until `end()`. */
  start(): void {
    this.isActive = true
  }

  /**
   * Returns `true` when gated (caller MUST NOT send immediately), or `false`
   * when ungated (caller should send immediately).
   */
  enqueue(item: T): boolean {
    if (!this.isActive) return false
    this.pendingItems.push(item)
    return true
  }

  /** End gating and drain buffered items in FIFO arrival order. */
  end(): T[] {
    this.isActive = false
    return this.pendingItems.splice(0)
  }

  /**
   * Pause gating (e.g. on transport loss mid-flush) and return queued items so
   * the caller can re-stage them without silently dropping user messages.
   */
  deactivate(): T[] {
    this.isActive = false
    return this.pendingItems.splice(0)
  }

  /** Permanently discard buffered items on teardown; returns dropped count. */
  drop(): number {
    this.isActive = false
    const count = this.pendingItems.length
    this.pendingItems.length = 0
    return count
  }
}
