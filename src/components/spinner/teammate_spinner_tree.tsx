import React from 'react'
import { FIGURES } from '../../constants/figures.js'
import { Box } from '../../ink/components/box.js'
import { Text } from '../../ink/components/text.js'
import type { TaskState } from '../../tasks/types.js'
import { ThemedText } from '../design_system/themed_text.js'
import {
  getRunningTeammatesSorted,
  resolveAgentColor,
} from '../tasks/task_status_utils.js'

export type TeammateSpinnerTreeProps = {
  tasks: Record<string, TaskState>
  viewingAgentTaskId?: string
  selectedIndex?: number
  isInSelectionMode?: boolean
  leaderVerb?: string
  leaderTokenCount?: number
  leaderIdleText?: string
}

export function TeammateSpinnerTree({
  tasks,
  viewingAgentTaskId,
  selectedIndex = -1,
  isInSelectionMode = false,
  leaderVerb,
  leaderTokenCount,
  leaderIdleText,
}: TeammateSpinnerTreeProps): React.ReactNode {
  const teammateTasks = getRunningTeammatesSorted(tasks)
  if (teammateTasks.length === 0) return null

  const isLeaderForegrounded = viewingAgentTaskId === undefined
  const isLeaderSelected = isInSelectionMode && selectedIndex === -1
  const isLeaderHighlighted = isLeaderForegrounded || isLeaderSelected

  return (
    <Box flexDirection="column" marginTop={1}>
      <Box paddingLeft={3}>
        <Text>
          <ThemedText
            color={isLeaderSelected ? 'suggestion' : undefined}
            bold={isLeaderHighlighted}
          >
            {isLeaderSelected ? FIGURES.pointer : ' '}
          </ThemedText>
          <ThemedText
            dimColor={!isLeaderHighlighted}
            bold={isLeaderHighlighted}
          >
            {isLeaderHighlighted ? '╒═' : '┌─'}{' '}
          </ThemedText>
          <ThemedText
            bold={isLeaderHighlighted}
            color={
              isLeaderSelected ? 'suggestion' : 'cyan_FOR_SUBAGENTS_ONLY'
            }
          >
            team-lead
          </ThemedText>
          {!isLeaderForegrounded && leaderVerb ? (
            <ThemedText dimColor>: {leaderVerb}…</ThemedText>
          ) : null}
          {!isLeaderForegrounded && !leaderVerb && leaderIdleText ? (
            <ThemedText dimColor>: {leaderIdleText}</ThemedText>
          ) : null}
          {leaderTokenCount !== undefined && leaderTokenCount > 0 ? (
            <ThemedText dimColor={!isLeaderHighlighted}>
              {' '}
              · {leaderTokenCount.toLocaleString()} tokens
            </ThemedText>
          ) : null}
          {isLeaderHighlighted ? (
            <ThemedText dimColor> · Shift+↑/↓ to select</ThemedText>
          ) : null}
        </Text>
      </Box>

      {teammateTasks.map((teammate, idx) => {
        const isLast = !isInSelectionMode && idx === teammateTasks.length - 1
        const isSelected = isInSelectionMode && selectedIndex === idx
        const isForegrounded = viewingAgentTaskId === teammate.id
        const isHighlighted = isForegrounded || isSelected
        const branch = isHighlighted
          ? isLast
            ? '╘═'
            : '╞═'
          : isLast
            ? '└─'
            : '├─'
        const color = resolveAgentColor(teammate.identity.color) ?? 'claude'
        const tokCount = teammate.progress?.tokenCount ?? 0

        return (
          <Box key={teammate.id} paddingLeft={3}>
            <Text>
              <ThemedText
                color={isSelected ? 'suggestion' : undefined}
                bold={isHighlighted}
              >
                {isSelected ? FIGURES.pointer : ' '}
              </ThemedText>
              <ThemedText dimColor={!isHighlighted} bold={isHighlighted}>
                {branch}{' '}
              </ThemedText>
              <ThemedText
                bold={isHighlighted}
                color={isSelected ? 'suggestion' : color}
              >
                @{teammate.identity.agentName}
              </ThemedText>
              <ThemedText dimColor>
                :{' '}
                {teammate.isIdle
                  ? 'Idle'
                  : `${(teammate as { spinnerVerb?: string }).spinnerVerb ?? 'Working'}…`}
              </ThemedText>
              {tokCount > 0 ? (
                <ThemedText dimColor={!isHighlighted}>
                  {' '}
                  · {tokCount.toLocaleString()} tokens
                </ThemedText>
              ) : null}
            </Text>
          </Box>
        )
      })}
    </Box>
  )
}
