import React, { useEffect, useState } from 'react'
import { Box } from '../../ink/components/box.js'
import { useInput } from '../../ink/hooks/use_input.js'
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
 * Interactive Swarm team & teammate inspection dialog with multi-team
 * switching and live status refresh.
 */
export function TeamsDialog({
  teamName,
  leadSessionId,
  onSelectTeammate,
  onClose,
}: TeamsDialogProps): React.ReactNode {
  const [, setPollTick] = useState(0)
  const [teamIdx, setTeamIdx] = useState(0)
  const [inspectedAgentId, setInspectedAgentId] = useState<string | null>(null)

  useEffect(() => {
    if (process.env.NODE_ENV === 'test') return
    const timer = setInterval(() => setPollTick(t => t + 1), 1000)
    timer.unref?.()
    return () => clearInterval(timer)
  }, [])

  const teams = teamName ? [{ name: teamName }] : discoverTeams(leadSessionId)
  const clampedIdx =
    teams.length === 0 ? 0 : Math.min(teamIdx, teams.length - 1)
  const activeTeamName = teamName ?? teams[clampedIdx]?.name
  const statuses = activeTeamName ? getTeammateStatuses(activeTeamName) : []
  const inspected = inspectedAgentId
    ? statuses.find(s => s.agentId === inspectedAgentId) ?? null
    : null

  useInput(
    (_input, key, event) => {
      if (inspected) return
      if (teams.length <= 1) return
      if (key.tab || key.leftArrow || key.rightArrow) {
        const delta = key.leftArrow || (key.tab && key.shift) ? -1 : 1
        setTeamIdx(prev => (prev + delta + teams.length) % teams.length)
        event.stopImmediatePropagation()
      }
    },
    { isActive: teams.length > 1 && !inspected },
  )

  return (
    <Dialog
      title={
        inspected
          ? `Teammate: @${inspected.name}`
          : activeTeamName
            ? `Team: ${activeTeamName}`
            : 'Swarm Teams'
      }
      subtitle={
        inspected
          ? `${inspected.status}${inspected.model ? ` · ${inspected.model}` : ''}`
          : teams.length > 1
            ? `Team ${clampedIdx + 1}/${teams.length} (${teams.map(t => t.name).join(', ')}) · Tab/←/→ switch team`
            : undefined
      }
      dismissOnEnter={statuses.length === 0 || inspected !== null}
      onCancel={() => {
        if (inspected) {
          setInspectedAgentId(null)
        } else {
          onClose()
        }
      }}
    >
      {inspected ? (
        <Box flexDirection="column">
          <ThemedText>Agent ID: {inspected.agentId}</ThemedText>
          <ThemedText>Status: {inspected.status}</ThemedText>
          {inspected.model ? (
            <ThemedText>Model: {inspected.model}</ThemedText>
          ) : null}
          {inspected.worktreePath || inspected.cwd ? (
            <ThemedText dimColor>
              Workspace: {inspected.worktreePath ?? inspected.cwd}
            </ThemedText>
          ) : null}
        </Box>
      ) : statuses.length === 0 ? (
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
            } else if (found) {
              setInspectedAgentId(found.agentId)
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
