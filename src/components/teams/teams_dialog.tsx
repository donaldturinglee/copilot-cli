import React from 'react'
import { Box } from '../../ink/components/box.js'
import {
  discoverTeams,
  getTeammateStatuses,
} from '../../utilities/team_discovery.js'
import { Select } from '../custom_select/select.js'
import { Dialog } from '../design_system/dialog.js'
import { ThemedText } from '../design_system/themed_text.js'

export interface TeamsDialogProps {
  teamName?: string
  leadSessionId?: string
  onSelectTeammate?: (agentId: string, name: string) => void
  onClose: () => void
}

/**
 * Interactive Swarm team & teammate inspection dialog.
 */
export function TeamsDialog({
  teamName,
  leadSessionId,
  onSelectTeammate,
  onClose,
}: TeamsDialogProps): React.ReactNode {
  const activeTeamName = teamName ?? discoverTeams(leadSessionId)[0]?.name
  const statuses = activeTeamName ? getTeammateStatuses(activeTeamName) : []

  return (
    <Dialog
      title={activeTeamName ? `Team: ${activeTeamName}` : 'Swarm Teams'}
      onCancel={onClose}
    >
      {statuses.length === 0 ? (
        <Box flexDirection="column" gap={1}>
          <ThemedText dimColor>No active swarm teammates found.</ThemedText>
        </Box>
      ) : (
        <Select
          options={[
            ...statuses.map(s => ({
              label: `@${s.name} (${s.status}${s.model ? ` · ${s.model}` : ''})`,
              value: s.agentId,
              description: s.worktreePath ?? s.cwd,
            })),
            { label: 'Close', value: '__close__' },
          ]}
          onChange={val => {
            if (val === '__close__') {
              onClose()
              return
            }
            const found = statuses.find(s => s.agentId === val)
            if (found && onSelectTeammate) {
              onSelectTeammate(found.agentId, found.name)
            } else {
              onClose()
            }
          }}
          onCancel={onClose}
        />
      )}
    </Dialog>
  )
}
