import { useCallback, useState } from 'react'
import {
  fetchCurrentBranchPrStatus,
  type GhPrStatusInfo,
} from '../utilities/gh_pr_status.js'

export function usePrStatus() {
  const [prStatus, setPrStatus] = useState<GhPrStatusInfo | null>(null)
  const refreshPrStatus = useCallback(async (cwd?: string) => {
    const status = await fetchCurrentBranchPrStatus(cwd)
    setPrStatus(status)
    return status
  }, [])
  return { prStatus, refreshPrStatus }
}
