import { useMemo } from 'react'

export function useIdeConnectionStatus(connected: boolean, ideName?: string) {
  return useMemo(
    () => ({
      status: connected ? ('connected' as const) : ('disconnected' as const),
      label: connected ? `Connected to ${ideName ?? 'IDE'}` : 'IDE disconnected',
    }),
    [connected, ideName],
  )
}
