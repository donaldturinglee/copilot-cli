/**
 * Initializes Stop hooks and team-wide allowed path rules for swarm teammates.
 */

import type { AppState } from '../../state/app_state_store.js'
import { logForDebugging } from '../debug.js'
import { addSessionHook } from '../hooks/session_hooks.js'
import { applyPermissionUpdate } from '../permissions/permission_update.js'
import { jsonStringify } from '../slow_operations.js'
import { getTeammateColor } from '../teammate.js'
import {
  createIdleNotification,
  getLastPeerDmSummary,
  writeToMailbox,
} from '../teammate_mailbox.js'
import { TEAM_LEAD_NAME } from './constants.js'
import { readTeamFile, setMemberActive } from './team_helpers.js'

export function initializeTeammateHooks(
  setAppState: (updater: (prev: AppState) => AppState) => void,
  sessionId: string,
  teamInfo: { teamName: string; agentId: string; agentName: string },
): void {
  const { teamName, agentId, agentName } = teamInfo

  const teamFile = readTeamFile(teamName)
  if (!teamFile) {
    logForDebugging(`[TeammateInit] Team file not found for team: ${teamName}`)
    return
  }

  const leadAgentId = teamFile.leadAgentId

  if (teamFile.teamAllowedPaths && teamFile.teamAllowedPaths.length > 0) {
    for (const allowedPath of teamFile.teamAllowedPaths) {
      const ruleContent = allowedPath.path.startsWith('/')
        ? `/${allowedPath.path}/**`
        : `${allowedPath.path}/**`

      setAppState(prev => ({
        ...prev,
        toolPermissionContext: applyPermissionUpdate(
          prev.toolPermissionContext,
          {
            type: 'addRules',
            rules: [
              {
                toolName: allowedPath.toolName,
                ruleContent,
              },
            ],
            behavior: 'allow',
            destination: 'session',
          },
        ),
      }))
    }
  }

  const leadMember = teamFile.members.find(m => m.agentId === leadAgentId)
  const leadAgentName = leadMember?.name || TEAM_LEAD_NAME

  if (agentId === leadAgentId) {
    return
  }

  addSessionHook(setAppState, sessionId, 'Stop', '', {
    type: 'function',
    timeout: 10_000,
    errorMessage: 'Failed to send idle notification to team leader',
    callback: async messages => {
      void setMemberActive(teamName, agentName, false)
      const notification = createIdleNotification(agentName, {
        idleReason: 'available',
        summary: getLastPeerDmSummary(messages),
      })
      await writeToMailbox(
        leadAgentName,
        {
          from: agentName,
          text: jsonStringify(notification),
          timestamp: new Date().toISOString(),
          color: getTeammateColor(),
        },
        teamName,
      )
      return true
    },
  })
}
