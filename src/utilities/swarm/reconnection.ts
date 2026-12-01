/**
 * Swarm reconnection & initial `teamContext` computation for fresh and resumed
 * teammate sessions.
 */

import type { AppState } from '../../state/app_state_store.js'
import { logForDebugging } from '../debug.js'
import { logError } from '../log.js'
import { getDynamicTeamContext } from '../teammate.js'
import {
  getTeamFilePath,
  readTeamFile,
  type TeamContext,
} from './team_helpers.js'

export function computeInitialTeamContext(): TeamContext | undefined {
  const context = getDynamicTeamContext()
  if (!context?.teamName || !context?.agentName) {
    return undefined
  }

  const { teamName, agentId, agentName } = context
  const teamFile = readTeamFile(teamName)
  if (!teamFile) {
    logError(
      new Error(
        `[computeInitialTeamContext] Could not read team file for ${teamName}`,
      ),
    )
    return undefined
  }

  const teamFilePath = getTeamFilePath(teamName)
  const isLeader = !agentId

  return {
    teamName,
    teamFilePath,
    leadAgentId: teamFile.leadAgentId,
    selfAgentId: agentId,
    selfAgentName: agentName,
    isLeader,
    teammates: {},
  }
}

export function initializeTeammateContextFromSession(
  setAppState: (updater: (prev: AppState) => AppState) => void,
  teamName: string,
  agentName: string,
): void {
  const teamFile = readTeamFile(teamName)
  if (!teamFile) {
    logError(
      new Error(
        `[initializeTeammateContextFromSession] Could not read team file for ${teamName} (agent: ${agentName})`,
      ),
    )
    return
  }

  const member = teamFile.members.find(m => m.name === agentName)
  if (!member) {
    logForDebugging(
      `[Reconnection] Member ${agentName} not found in team ${teamName}`,
    )
  }

  const teamContext: TeamContext = {
    teamName,
    teamFilePath: getTeamFilePath(teamName),
    leadAgentId: teamFile.leadAgentId,
    selfAgentId: member?.agentId,
    selfAgentName: agentName,
    isLeader: false,
    teammates: {},
  }

  setAppState(prev => ({
    ...prev,
    teamContext,
  }))
}
