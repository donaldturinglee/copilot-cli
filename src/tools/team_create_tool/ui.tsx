import React from 'react'
import { MessageResponse } from '../../components/message_response.js'
import { Text } from '../../ink.js'
import type { SpawnTeamOutput } from '../../utilities/swarm/team_helpers.js'

export function renderTeamCreateUseMessage(input: {
  team_name?: string
  description?: string
}): React.ReactNode {
  return input.team_name ? `create team: ${input.team_name}` : 'create team'
}

export function renderTeamCreateResultMessage(
  output: SpawnTeamOutput,
): React.ReactNode {
  return (
    <MessageResponse>
      <Text>
        Created team &quot;{output.team_name}&quot; (lead: {output.lead_agent_id})
      </Text>
    </MessageResponse>
  )
}
