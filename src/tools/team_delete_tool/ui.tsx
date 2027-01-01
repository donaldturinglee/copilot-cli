import React from 'react'
import { MessageResponse } from '../../components/message_response.js'
import { Text } from '../../ink.js'
import type { CleanupOutput } from '../../utilities/swarm/team_helpers.js'

export function renderTeamDeleteUseMessage(): React.ReactNode {
  return 'cleanup team: current'
}

export function renderTeamDeleteResultMessage(
  output: CleanupOutput,
): React.ReactNode {
  return (
    <MessageResponse>
      <Text color={output.success ? undefined : 'warning'}>
        {output.message}
      </Text>
    </MessageResponse>
  )
}
