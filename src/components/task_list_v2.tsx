import React, { useMemo } from 'react'
import { FIGURES } from '../constants/figures.js'
import { Box } from '../ink/components/box.js'
import { Text } from '../ink/components/text.js'
import { useOptionalAppState } from '../state/app_state.js'
import { isInProcessTeammateTask, type TaskState } from '../tasks/types.js'
import { ThemedText } from './design_system/themed_text.js'
import { resolveAgentColor } from './tasks/task_status_utils.js'

const MAX_DISPLAYED_TASKS = 10

export type TodoTaskStatus = 'pending' | 'in_progress' | 'completed'

export type TodoTaskItem = {
  id: string
  subject: string
  description?: string
  activeForm?: string
  status: TodoTaskStatus
  owner?: string
  blockedBy?: string[]
}

export type TaskItemData = TodoTaskItem

export type TaskListV2Props = {
  tasks: readonly TodoTaskItem[]
  isStandalone?: boolean
}

export function TaskListV2({
  tasks,
  isStandalone = false,
}: TaskListV2Props): React.ReactNode {
  const rawAppTasks = useOptionalAppState(s => s.tasks)

  const ownerColorMap = useMemo(() => {
    const colors: Record<string, ReturnType<typeof resolveAgentColor>> = {}
    if (!rawAppTasks) {
      return colors
    }
    for (const task of Object.values(rawAppTasks as Record<string, TaskState>)) {
      if (isInProcessTeammateTask(task)) {
        const resolved = resolveAgentColor(task.identity.color)
        if (resolved) {
          colors[task.identity.agentName] = resolved
        }
      }
    }
    return colors
  }, [rawAppTasks])

  if (tasks.length === 0) {
    return null
  }

  const openIds = new Set(
    tasks.filter(t => t.status !== 'completed').map(t => t.id),
  )

  const completedCount = tasks.filter(t => t.status === 'completed').length
  const visibleTasks = useMemo(() => {
    if (tasks.length <= MAX_DISPLAYED_TASKS) {
      return [...tasks]
    }
    const inProgress = tasks.filter(t => t.status === 'in_progress')
    const pending = tasks.filter(t => t.status === 'pending')
    const completed = tasks.filter(t => t.status === 'completed')
    const active = [...inProgress, ...pending]
    if (active.length >= MAX_DISPLAYED_TASKS) {
      return active.slice(0, MAX_DISPLAYED_TASKS)
    }
    const completedSlots = MAX_DISPLAYED_TASKS - active.length
    const keptIds = new Set([
      ...active.map(t => t.id),
      ...completed.slice(-completedSlots).map(t => t.id),
    ])
    return tasks.filter(t => keptIds.has(t.id))
  }, [tasks])
  const hiddenCount = Math.max(0, tasks.length - visibleTasks.length)

  return (
    <Box
      flexDirection="column"
      marginTop={isStandalone ? 1 : 0}
      paddingLeft={isStandalone ? 2 : 0}
    >
      {isStandalone ? (
        <ThemedText bold color="claude">
          Tasks ({completedCount}/{tasks.length} done)
        </ThemedText>
      ) : null}
      {visibleTasks.map(item => {
        const isCompleted = item.status === 'completed'
        const isInProgress = item.status === 'in_progress'
        const icon = isCompleted
          ? FIGURES.tick
          : isInProgress
            ? FIGURES.squareSmallFilled
            : '◻'
        const iconColor = isCompleted
          ? 'success'
          : isInProgress
            ? 'claude'
            : undefined

        const label =
          isInProgress && item.activeForm ? item.activeForm : item.subject
        const activeBlockers = (item.blockedBy ?? []).filter(id =>
          openIds.has(id),
        )
        const ownerNormalized = item.owner?.replace(/^@/, '')
        const ownerColor = ownerNormalized
          ? ownerColorMap[ownerNormalized]
          : undefined

        return (
          <Box key={item.id} flexDirection="row" gap={1}>
            <Box flexShrink={0}>
              <ThemedText
                color={iconColor}
                dimColor={item.status === 'pending'}
              >
                {icon}
              </ThemedText>
            </Box>
            <Box flexShrink={1}>
              <Text
                bold={isInProgress}
                strikethrough={isCompleted}
                dimColor={isCompleted || activeBlockers.length > 0}
                wrap="truncate-end"
              >
                {label}
              </Text>
            </Box>
            {ownerNormalized ? (
              <ThemedText color={ownerColor} dimColor={!ownerColor}>
                (@{ownerNormalized})
              </ThemedText>
            ) : null}
            {activeBlockers.length > 0 ? (
              <ThemedText dimColor>
                [blocked by {activeBlockers.map(id => `#${id}`).join(', ')}]
              </ThemedText>
            ) : null}
          </Box>
        )
      })}
      {hiddenCount > 0 ? (
        <ThemedText dimColor>
          {FIGURES.ellipsis} +{hiddenCount} more
        </ThemedText>
      ) : null}
    </Box>
  )
}
