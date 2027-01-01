import React, { useEffect, useMemo, useRef, useState } from 'react'
import { FIGURES } from '../../constants/figures.js'
import { useTerminalSize } from '../../hooks/use_terminal_size.js'
import { Box } from '../../ink/components/box.js'
import { Text } from '../../ink/components/text.js'
import type { Key, KeyboardEvent } from '../../ink/events/keyboard_event.js'
import { useInput } from '../../ink/hooks/use_input.js'
import {
  useAppState,
  useAppStateStore,
  useSetAppState,
} from '../../state/app_state.js'
import { enterTeammateView } from '../../state/teammate_view_helpers.js'
import { stopTask } from '../../tasks/stop_task.js'
import {
  isBackgroundTask,
  isPanelAgentTask,
  type TaskState,
} from '../../tasks/types.js'
import type { ToolUseContext } from '../../tool.js'
import type { LocalJsxCommandOnDone } from '../../types/command.js'
import { Byline } from '../design_system/byline.js'
import { Dialog } from '../design_system/dialog.js'
import { KeyboardShortcutHint } from '../design_system/keyboard_shortcut_hint.js'
import { ThemedText } from '../design_system/themed_text.js'
import { AsyncAgentDetailDialog } from './async_agent_detail_dialog.js'
import { BackgroundTask } from './background_task.js'
import { DreamDetailDialog } from './dream_detail_dialog.js'
import { InProcessTeammateDetailDialog } from './in_process_teammate_detail_dialog.js'
import { RemoteSessionDetailDialog } from './remote_session_detail_dialog.js'
import { ShellDetailDialog } from './shell_detail_dialog.js'
import { getTaskStatusColor, getTaskStatusIcon } from './task_status_utils.js'

export type BackgroundTasksDialogProps = {
  onDone: LocalJsxCommandOnDone
  toolUseContext?: ToolUseContext
  initialDetailTaskId?: string
}

type CategorizedGroup = {
  category: string
  items: TaskState[]
}

function categorizeTasks(tasks: readonly TaskState[]): CategorizedGroup[] {
  const teammates: TaskState[] = []
  const agents: TaskState[] = []
  const shells: TaskState[] = []
  const monitors: TaskState[] = []
  const remotes: TaskState[] = []
  const workflows: TaskState[] = []
  const dreams: TaskState[] = []

  for (const task of tasks) {
    switch (task.type) {
      case 'in_process_teammate':
        teammates.push(task)
        break
      case 'local_agent':
        agents.push(task)
        break
      case 'local_bash':
        if (task.kind === 'monitor') {
          monitors.push(task)
        } else {
          shells.push(task)
        }
        break
      case 'monitor_mcp':
        monitors.push(task)
        break
      case 'remote_agent':
        remotes.push(task)
        break
      case 'local_workflow':
        workflows.push(task)
        break
      case 'dream':
        dreams.push(task)
        break
    }
  }

  const groups: CategorizedGroup[] = []
  if (teammates.length > 0) {
    groups.push({ category: 'Teammates', items: teammates })
  }
  if (agents.length > 0) {
    groups.push({ category: 'Agents', items: agents })
  }
  if (shells.length > 0) {
    groups.push({ category: 'Shells', items: shells })
  }
  if (monitors.length > 0) {
    groups.push({ category: 'Monitors', items: monitors })
  }
  if (remotes.length > 0) {
    groups.push({ category: 'Remote sessions', items: remotes })
  }
  if (workflows.length > 0) {
    groups.push({ category: 'Workflows', items: workflows })
  }
  if (dreams.length > 0) {
    groups.push({ category: 'Memory', items: dreams })
  }
  return groups
}

export function BackgroundTasksDialog({
  onDone,
  toolUseContext,
  initialDetailTaskId,
}: BackgroundTasksDialogProps): React.ReactNode {
  const { columns, rows } = useTerminalSize()
  const store = useAppStateStore()
  const setAppState = useSetAppState()
  const rawTasks = useAppState(s => s.tasks)

  const tasksMap = rawTasks as Record<string, TaskState>

  const allTasks = useMemo(() => {
    return Object.values(tasksMap)
      .filter(t => {
        if ('isBackgrounded' in t && t.isBackgrounded === false) {
          return false
        }
        return (
          isBackgroundTask(t as unknown) ||
          isPanelAgentTask(t as unknown) ||
          t.status === 'running' ||
          t.status === 'pending'
        )
      })
      .sort((a, b) => b.startTime - a.startTime)
  }, [tasksMap])

  const groups = useMemo(() => categorizeTasks(allTasks), [allTasks])
  const flatItems = useMemo(
    () => groups.flatMap(group => group.items),
    [groups],
  )

  const initialSingleTask = useRef<string | null>(
    initialDetailTaskId ?? (flatItems.length === 1 ? flatItems[0]!.id : null),
  )
  const openedDirectlyToDetail = useRef<boolean>(
    initialSingleTask.current !== null,
  )

  const [selectedIndex, setSelectedIndex] = useState(0)
  const [detailTaskId, setDetailTaskId] = useState<string | null>(
    initialSingleTask.current,
  )

  useEffect(() => {
    if (selectedIndex >= flatItems.length && flatItems.length > 0) {
      setSelectedIndex(flatItems.length - 1)
    }
  }, [flatItems.length, selectedIndex])

  const dismiss = (): void => {
    onDone('Background tasks dialog dismissed', { display: 'skip' })
  }

  const handleKillTask = (taskId: string): void => {
    void stopTask(taskId, () => store.getState(), setAppState)
  }

  const handleForegroundTask = (taskId: string): void => {
    enterTeammateView(taskId, setAppState)
    onDone('Viewing agent transcript', { display: 'skip' })
  }

  const selectedTask = flatItems[selectedIndex]
  const detailTask = detailTaskId ? tasksMap[detailTaskId] : undefined

  const dispatchListAction = (input: string, key: Key): boolean => {
    if (detailTask) {
      return false
    }
    if (key.escape || input === 'q') {
      dismiss()
      return true
    }
    if (flatItems.length === 0) {
      if (key.return || input === ' ') {
        dismiss()
        return true
      }
      return false
    }
    if (key.upArrow || input === 'k') {
      setSelectedIndex(prev => (prev > 0 ? prev - 1 : flatItems.length - 1))
      return true
    }
    if (key.downArrow || input === 'j') {
      setSelectedIndex(prev => (prev < flatItems.length - 1 ? prev + 1 : 0))
      return true
    }
    if (key.return && selectedTask) {
      openedDirectlyToDetail.current = false
      setDetailTaskId(selectedTask.id)
      return true
    }
    if (
      input === 'x' &&
      selectedTask &&
      (selectedTask.status === 'running' || selectedTask.status === 'pending')
    ) {
      handleKillTask(selectedTask.id)
      return true
    }
    if (
      input === 'f' &&
      selectedTask &&
      (selectedTask.type === 'in_process_teammate' ||
        selectedTask.type === 'local_agent')
    ) {
      handleForegroundTask(selectedTask.id)
      return true
    }
    return false
  }

  useInput(
    (input, key, event) => {
      if (dispatchListAction(input, key)) {
        event.stopImmediatePropagation()
      }
    },
    { isActive: !detailTask },
  )

  if (detailTask) {
    const canGoBack = !openedDirectlyToDetail.current && flatItems.length > 1
    const handleBack = canGoBack ? () => setDetailTaskId(null) : undefined

    switch (detailTask.type) {
      case 'local_bash':
      case 'monitor_mcp':
        return (
          <ShellDetailDialog
            shell={detailTask}
            onDone={dismiss}
            onBack={handleBack}
            onKillShell={() => handleKillTask(detailTask.id)}
          />
        )
      case 'dream':
        return (
          <DreamDetailDialog
            task={detailTask}
            onDone={dismiss}
            onBack={handleBack}
            onKill={() => handleKillTask(detailTask.id)}
          />
        )
      case 'local_agent':
        return (
          <AsyncAgentDetailDialog
            agent={detailTask}
            onDone={dismiss}
            onBack={handleBack}
            onKillAgent={() => handleKillTask(detailTask.id)}
            tools={toolUseContext?.options?.tools}
          />
        )
      case 'in_process_teammate':
        return (
          <InProcessTeammateDetailDialog
            teammate={detailTask}
            onDone={dismiss}
            onBack={handleBack}
            onKill={() => handleKillTask(detailTask.id)}
            onForeground={() => handleForegroundTask(detailTask.id)}
            tools={toolUseContext?.options?.tools}
          />
        )
      case 'remote_agent':
        return (
          <RemoteSessionDetailDialog
            session={detailTask}
            onDone={dismiss}
            onBack={handleBack}
            onKill={() => handleKillTask(detailTask.id)}
            toolUseContext={toolUseContext}
          />
        )
      case 'local_workflow':
        // Fall through to list view if workflow has no dedicated modal
        break
    }
  }

  const runningCount = flatItems.filter(
    t => t.status === 'running' || t.status === 'pending',
  ).length
  const subtitle =
    flatItems.length === 0
      ? 'No active background tasks'
      : `${runningCount} active`

  const canStopSelected =
    selectedTask !== undefined &&
    (selectedTask.status === 'running' || selectedTask.status === 'pending')
  const canForegroundSelected =
    selectedTask !== undefined &&
    (selectedTask.type === 'in_process_teammate' ||
      selectedTask.type === 'local_agent')

  const maxVisibleTasks = Math.max(4, Math.min(10, rows - 12))
  const windowStart = Math.max(
    0,
    Math.min(
      selectedIndex - Math.floor(maxVisibleTasks / 2),
      Math.max(0, flatItems.length - maxVisibleTasks),
    ),
  )
  const windowEnd = Math.min(flatItems.length, windowStart + maxVisibleTasks)
  const hiddenAbove = windowStart
  const hiddenBelow = Math.max(0, flatItems.length - windowEnd)

  let itemCursor = 0

  return (
    <Box flexDirection="column">
      <Dialog
        title="Background tasks"
        subtitle={subtitle}
        borderColor="background"
        onCancel={dismiss}
        isCancelActive={false}
        width={Math.min(Math.max(48, columns - 4), 100)}
        footer={
          <Byline>
            {flatItems.length > 1 ? (
              <KeyboardShortcutHint shortcut="↑/↓" action="select" />
            ) : null}
            {flatItems.length > 0 ? (
              <KeyboardShortcutHint shortcut="Enter" action="details" />
            ) : null}
            {canForegroundSelected ? (
              <KeyboardShortcutHint shortcut="f" action="view transcript" />
            ) : null}
            {canStopSelected ? (
              <KeyboardShortcutHint shortcut="x" action="stop" />
            ) : null}
            <KeyboardShortcutHint shortcut="Esc" action="close" />
          </Byline>
        }
      >
        {flatItems.length === 0 ? (
          <ThemedText dimColor>No tasks currently in background</ThemedText>
        ) : (
          <Box flexDirection="column" gap={1}>
            {hiddenAbove > 0 ? (
              <ThemedText dimColor>
                {FIGURES.arrowUp} {hiddenAbove} more above
              </ThemedText>
            ) : null}
            {groups.map(group => {
              const groupStart = itemCursor
              itemCursor += group.items.length
              const sliceFrom = Math.max(0, windowStart - groupStart)
              const sliceTo = Math.min(
                group.items.length,
                Math.max(0, windowEnd - groupStart),
              )
              if (sliceFrom >= sliceTo) return null
              const visibleGroupItems = group.items.slice(sliceFrom, sliceTo)
              return (
                <Box key={group.category} flexDirection="column">
                  <ThemedText bold dimColor>
                    {group.category} ({group.items.length})
                  </ThemedText>
                  {visibleGroupItems.map((item, localIdx) => {
                    const currentIdx = groupStart + sliceFrom + localIdx
                    const isSelected = currentIdx === selectedIndex
                    const icon = getTaskStatusIcon(item.status)
                    const statusColor = getTaskStatusColor(item.status)
                    return (
                      <Box key={item.id} flexDirection="row" gap={1}>
                        <ThemedText
                          color={isSelected ? 'suggestion' : undefined}
                        >
                          {isSelected ? FIGURES.pointer : ' '}
                        </ThemedText>
                        <ThemedText color={statusColor}>{icon}</ThemedText>
                        <Box flexGrow={1} flexShrink={1}>
                          <BackgroundTask task={item} />
                        </Box>
                      </Box>
                    )
                  })}
                </Box>
              )
            })}
            {hiddenBelow > 0 ? (
              <ThemedText dimColor>
                {FIGURES.arrowDown} {hiddenBelow} more below
              </ThemedText>
            ) : null}
          </Box>
        )}
      </Dialog>
    </Box>
  )
}
