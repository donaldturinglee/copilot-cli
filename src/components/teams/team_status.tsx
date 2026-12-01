import React from 'react'
import { Box } from '../../ink/components/box.js'
import {
  discoverTeams,
  getTeammateStatuses,
  type TeamSummary,
} from '../../utilities/team_discovery.js'
import { ThemedText } from '../design_system/themed_text.js'

export interface TeamStatusProps {
  teamName?: string
  leadSessionId?: string
}

/**
 * Compact status pill summarizing active Swarm team members and idle/running counts.
 */
export function TeamStatus({
  teamName,
  leadSessionId,
}: TeamStatusProps): React.ReactNode {
  if (teamName) {
    const members = getTeammateStatuses(teamName)
    const running = members.filter(m => m.status === 'running').length
    const idle = members.length - running
    return (
      <Box flexDirection="row" gap={1}>
        <ThemedText bold color="claude">
          Team {teamName}
        </ThemedText>
        <ThemedText dimColor>
          ({members.length} teammates · {running} running · {idle} idle)
        </ThemedText>
      </Box>
    )
  }

  const summaries: TeamSummary[] = discoverTeams(leadSessionId)
  if (summaries.length === 0) {
    return null
  }
  const first = summaries[0]!
  return (
    <Box flexDirection="row" gap={1}>
      <ThemedText bold color="claude">
        Team {first.name}
      </ThemedText>
      <ThemedText dimColor>
        ({first.memberCount} members · {first.runningCount} running)
      </ThemedText>
    </Box>
  )
}
