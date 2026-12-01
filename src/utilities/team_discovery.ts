/**
 * Team discovery and teammate status queries from `~/.copilot/teams/`.
 */

import { readdirSync } from 'fs'
import { getTeamsDir } from './env_utils.js'
import { isPaneBackend, type PaneBackendType } from './swarm/backends/types.js'
import { TEAM_LEAD_NAME } from './swarm/constants.js'
import { readTeamFile } from './swarm/team_helpers.js'

export type TeamSummary = {
  name: string
  memberCount: number
  runningCount: number
  idleCount: number
}

export type TeammateStatus = {
  name: string
  agentId: string
  agentType?: string
  model?: string
  prompt?: string
  status: 'running' | 'idle' | 'unknown'
  color?: string
  idleSince?: string
  tmuxPaneId: string
  cwd: string
  worktreePath?: string
  isHidden?: boolean
  backendType?: PaneBackendType
  mode?: string
}

export function getTeammateStatuses(teamName: string): TeammateStatus[] {
  const teamFile = readTeamFile(teamName)
  if (!teamFile) {
    return []
  }

  const hiddenPaneIds = new Set(teamFile.hiddenPaneIds ?? [])
  const statuses: TeammateStatus[] = []

  for (const member of teamFile.members) {
    if (member.name === TEAM_LEAD_NAME) {
      continue
    }

    const isActive = member.isActive !== false
    const status: 'running' | 'idle' = isActive ? 'running' : 'idle'

    statuses.push({
      name: member.name,
      agentId: member.agentId,
      agentType: member.agentType,
      model: member.model,
      prompt: member.prompt,
      status,
      color: member.color,
      tmuxPaneId: member.tmuxPaneId,
      cwd: member.cwd,
      worktreePath: member.worktreePath,
      isHidden: hiddenPaneIds.has(member.tmuxPaneId),
      backendType:
        member.backendType && isPaneBackend(member.backendType)
          ? member.backendType
          : undefined,
      mode: member.mode,
    })
  }

  return statuses
}

export function discoverTeams(leadSessionId?: string): TeamSummary[] {
  let entries: string[]
  try {
    entries = readdirSync(getTeamsDir())
  } catch {
    return []
  }

  const summaries: TeamSummary[] = []
  for (const entry of entries) {
    const teamFile = readTeamFile(entry)
    if (!teamFile) continue
    if (leadSessionId && teamFile.leadSessionId !== leadSessionId) {
      continue
    }
    const statuses = getTeammateStatuses(teamFile.name)
    summaries.push({
      name: teamFile.name,
      memberCount: statuses.length,
      runningCount: statuses.filter(s => s.status === 'running').length,
      idleCount: statuses.filter(s => s.status === 'idle').length,
    })
  }
  return summaries
}
