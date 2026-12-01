import React, { useMemo } from 'react'
import { FIGURES } from '../../constants/figures.js'
import { useTerminalSize } from '../../hooks/use_terminal_size.js'
import { Box } from '../../ink/components/box.js'
import { Text } from '../../ink/components/text.js'
import { useAppState } from '../../state/app_state.js'
import { getPillLabel, pillNeedsCta } from '../../tasks/pill_label.js'
import {
  isBackgroundTask,
  isPanelAgentTask,
  type TaskState,
} from '../../tasks/types.js'
import { ThemedText } from '../design_system/themed_text.js'
import {
  getRunningTeammatesSorted,
  resolveAgentColor,
  shouldHideTasksFooter,
} from './task_status_utils.js'

export type BackgroundTaskStatusProps = {
  selectedIndex?: number
  isInSelectionMode?: boolean
  onOpenDialog?: () => void
  allTasksSelectable?: boolean
}

export function BackgroundTaskStatus({
  selectedIndex,
  isInSelectionMode = false,
}: BackgroundTaskStatusProps): React.ReactNode {
  const { columns } = useTerminalSize()
  const rawTasks = useAppState(s => s.tasks)
  const viewingAgentTaskId = useAppState(s => s.viewingAgentTaskId)
  const viewSelectionMode = useAppState(s => s.viewSelectionMode)
  const selectedIpAgentIndex = useAppState(s => s.selectedIpAgentIndex)

  const tasks = rawTasks as Record<string, TaskState>

  const visibleTasks = useMemo(
    () =>
      Object.values(tasks).filter(
        t => isBackgroundTask(t) || isPanelAgentTask(t),
      ),
    [tasks],
  )

  const runningTeammates = useMemo(
    () => getRunningTeammatesSorted(tasks),
    [tasks],
  )

  if (
    shouldHideTasksFooter(tasks) &&
    visibleTasks.length === 0 &&
    viewingAgentTaskId === undefined
  ) {
    return null
  }

  // Teammate pill strip when teammates are active or currently viewing a teammate
  if (runningTeammates.length > 0 || viewingAgentTaskId !== undefined) {
    const activeIndex = selectedIndex ?? selectedIpAgentIndex
    const isSelecting =
      isInSelectionMode || viewSelectionMode === 'selecting-agent'
    const isViewingLeader = viewingAgentTaskId === undefined

    return (
      <Box flexDirection="row" gap={1} maxWidth={Math.max(20, columns - 4)}>
        <ThemedText
          bold={isViewingLeader || (isSelecting && activeIndex === 0)}
          color={
            isSelecting && activeIndex === 0
              ? 'suggestion'
              : isViewingLeader
                ? 'background'
                : undefined
          }
          dimColor={!isViewingLeader && !(isSelecting && activeIndex === 0)}
        >
          @main
        </ThemedText>
        {runningTeammates.map((teammate, idx) => {
          const pillIdx = idx + 1
          const isSelected = isSelecting && activeIndex === pillIdx
          const isViewing = viewingAgentTaskId === teammate.id
          const color = resolveAgentColor(teammate.identity.color)
          return (
            <ThemedText
              key={teammate.id}
              bold={isViewing || isSelected}
              color={isSelected ? 'suggestion' : color ?? 'background'}
              dimColor={!isViewing && !isSelected && teammate.isIdle}
            >
              @{teammate.identity.agentName}
              {teammate.awaitingPlanApproval ? ' (!)' : ''}
            </ThemedText>
          )
        })}
        <ThemedText dimColor>
          {FIGURES.bullet} Shift+↑/↓ select
        </ThemedText>
      </Box>
    )
  }

  const label = getPillLabel(visibleTasks)
  if (!label) {
    return null
  }

  const showManageHint = pillNeedsCta(visibleTasks)

  return (
    <Box flexDirection="row">
      <ThemedText
        color={isInSelectionMode ? 'suggestion' : 'background'}
        bold={isInSelectionMode}
      >
        {label}
      </ThemedText>
      {showManageHint ? (
        <Text dimColor> {FIGURES.bullet} ↓ to manage</Text>
      ) : null}
    </Box>
  )
}
