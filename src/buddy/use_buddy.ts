import { useMemo } from 'react'
import { getCompanion, isBuddyEnabled } from './companion.js'
import type { Companion } from './types.js'

export function useBuddy(): Companion | undefined {
  return useMemo(() => {
    if (!isBuddyEnabled()) return undefined
    return getCompanion()
  }, [])
}
