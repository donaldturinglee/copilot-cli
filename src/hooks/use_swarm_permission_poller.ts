import { useEffect } from 'react'
import type { SetAppState } from '../task.js'
import { readPendingPermissions } from '../utilities/swarm/permission_sync.js'
import { getTeamName } from '../utilities/teammate.js'

/**
 * Polls disk-backed `~/.copilot/teams/<team>/permissions/pending/` for external
 * pane-backend worker permission requests and surfaces them to the leader.
 */
export function useSwarmPermissionPoller(
  setAppState: SetAppState,
  options?: { enabled?: boolean; teamName?: string; intervalMs?: number },
): void {
  const enabled = options?.enabled ?? true
  const teamName = options?.teamName
  const intervalMs = options?.intervalMs ?? 1000

  useEffect(() => {
    if (!enabled) return
    let busy = false
    const poll = async () => {
      if (busy) return
      const activeTeam = teamName ?? getTeamName()
      if (!activeTeam) return
      busy = true
      try {
        const pending = await readPendingPermissions(activeTeam)
        if (pending.length === 0) {
          setAppState(prev => {
            if (!prev.pendingWorkerRequest?.requestId) return prev
            return {
              ...prev,
              pendingWorkerRequest: null,
            }
          })
          return
        }
        const first = pending[0]!
        setAppState(prev => {
          if (
            prev.pendingWorkerRequest?.toolUseId === first.toolUseId &&
            prev.pendingWorkerRequest?.requestId === first.id
          ) {
            return prev
          }
          return {
            ...prev,
            pendingWorkerRequest: {
              requestId: first.id,
              workerName: first.workerName,
              workerColor: first.workerColor,
              teamName: first.teamName,
              toolName: first.toolName,
              toolUseId: first.toolUseId,
              description: `[${first.workerName}] ${first.description}`,
            },
          }
        })
      } catch {
        // Ignore transient fs errors
      } finally {
        busy = false
      }
    }
    const timer = setInterval(() => void poll(), intervalMs)
    timer.unref?.()
    return () => clearInterval(timer)
  }, [enabled, teamName, intervalMs, setAppState])
}
