/**
 * Interruptible sleep signal used by the standalone bridge work-poll loop so
 * freeing a session slot wakes the poll loop immediately instead of waiting
 * out an idle/at-capacity backoff interval.
 */
export class CapacityWakeSignal {
  private resolver: (() => void) | null = null
  private timer: ReturnType<typeof setTimeout> | null = null

  /**
   * Sleeps up to `ms` milliseconds, or resolves early with `'woken'` if `wake()`
   * or `abortSignal` fires.
   */
  sleep(
    ms: number,
    abortSignal?: AbortSignal,
  ): Promise<'timeout' | 'woken' | 'aborted'> {
    if (abortSignal?.aborted) {
      return Promise.resolve('aborted')
    }
    return new Promise(resolve => {
      const onAbort = (): void => {
        this.cleanup()
        resolve('aborted')
      }
      if (abortSignal) {
        abortSignal.addEventListener('abort', onAbort, { once: true })
      }
      this.resolver = () => {
        abortSignal?.removeEventListener('abort', onAbort)
        this.cleanup()
        resolve('woken')
      }
      this.timer = setTimeout(() => {
        abortSignal?.removeEventListener('abort', onAbort)
        this.cleanup()
        resolve('timeout')
      }, Math.max(0, ms))
    })
  }

  wake(): void {
    const fn = this.resolver
    if (fn) {
      fn()
    }
  }

  private cleanup(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    this.resolver = null
  }
}
