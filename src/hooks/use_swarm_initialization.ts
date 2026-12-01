import { useEffect } from 'react'
import { isAgentSwarmsEnabled } from '../utilities/agent_swarms_enabled.js'
import { setLeaderTeamName } from '../utilities/tasks.js'
import { getTeamName } from '../utilities/teammate.js'

/**
 * Synchronizes Swarm team context into the shared task-board leader state on REPL startup.
 */
export function useSwarmInitialization(enabled = true): void {
  useEffect(() => {
    if (!enabled || !isAgentSwarmsEnabled()) return
    const team = getTeamName()
    if (team) {
      setLeaderTeamName(team)
    }
  }, [enabled])
}
