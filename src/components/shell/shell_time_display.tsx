import React, { useEffect, useState } from 'react'
import { ThemedText } from '../design_system/themed_text.js'

/**
 * Formats an elapsed millisecond duration into a compact human-readable label
 * (`250ms`, `4.2s`, `1m 15s`, `2h 5m`).
 */
export function formatElapsedDuration(ms: number): string {
  const safeMs = Number.isFinite(ms) ? Math.max(0, ms) : 0
  if (safeMs < 1000) {
    return `${Math.round(safeMs)}ms`
  }
  if (safeMs < 60_000) {
    return `${(safeMs / 1000).toFixed(1)}s`
  }
  if (safeMs < 3_600_000) {
    const minutes = Math.floor(safeMs / 60_000)
    const seconds = Math.floor((safeMs % 60_000) / 1000)
    return `${minutes}m ${seconds}s`
  }
  const hours = Math.floor(safeMs / 3_600_000)
  const minutes = Math.floor((safeMs % 3_600_000) / 60_000)
  return `${hours}h ${minutes}m`
}

export type ShellTimeDisplayProps = {
  startTimeMs: number
  endTimeMs?: number
  nowMs?: number
  tickIntervalMs?: number
}

export function ShellTimeDisplay({
  startTimeMs,
  endTimeMs,
  nowMs,
  tickIntervalMs = 200,
}: ShellTimeDisplayProps): React.ReactNode {
  const [liveNow, setLiveNow] = useState<number>(() => nowMs ?? Date.now())

  useEffect(() => {
    if (endTimeMs !== undefined || nowMs !== undefined) {
      return
    }
    setLiveNow(Date.now())
    const timer = setInterval(() => {
      setLiveNow(Date.now())
    }, tickIntervalMs)
    timer.unref?.()
    return () => {
      clearInterval(timer)
    }
  }, [endTimeMs, nowMs, startTimeMs, tickIntervalMs])

  const effectiveEnd = endTimeMs ?? nowMs ?? liveNow
  const elapsed = Math.max(0, effectiveEnd - startTimeMs)

  return <ThemedText dimColor>{formatElapsedDuration(elapsed)}</ThemedText>
}
