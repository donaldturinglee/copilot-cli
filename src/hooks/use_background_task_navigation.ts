import { useCallback, useMemo, useState } from 'react'
import { KeyboardEvent } from '../ink/events/keyboard_event.js'
import { useInput } from '../ink/hooks/use_input.js'
import {
  useAppState,
  useAppStateStore,
  useSetAppState,
} from '../state/app_state.js'
import {
  enterTeammateView,
  exitTeammateView,
} from '../state/teammate_view_helpers.js'
import { getRunningTeammatesSorted } from '../components/tasks/task_status_utils.js'
import { stopTask } from '../tasks/stop_task.js'
import {
  isBackgroundTask,
  isPanelAgentTask,
  type TaskState,
} from '../tasks/types.js'

export type UseBackgroundTaskNavigationOptions = {
  isDisabled?: boolean
  isInputEmpty?: boolean
  onOpenDialog?: (initialTaskId?: string) => void
}

export type UseBackgroundTaskNavigationResult = {
  isInSelectionMode: boolean
  selectedIndex: number
  setSelectedIndex: (index: number) => void
  enterSelectionMode: () => void
  exitSelectionMode: () => void
  handleKeyEvent: (event: KeyboardEvent) => boolean
}

/**
 * Keyboard navigation hook for the background task status pill and teammate strip:
 * - `Shift+Up` / `Shift+Down`: cycle directly between `@main` and running teammates
 * - `Down` (when prompt input is empty): enter pill selection mode or open `/tasks`
 * - While selecting: `Up`/`Down` moves selection, `Enter`/`f` opens/foregrounds,
 *   `k`/`x` stops the selected task, `Esc` exits selection mode.
 */
export function useBackgroundTaskNavigation({
  isDisabled = false,
  isInputEmpty = true,
  onOpenDialog,
}: UseBackgroundTaskNavigationOptions = {}): UseBackgroundTaskNavigationResult {
  const store = useAppStateStore()
  const setAppState = useSetAppState()
  const rawTasks = useAppState(s => s.tasks)
  const viewingAgentTaskId = useAppState(s => s.viewingAgentTaskId)
  const viewSelectionMode = useAppState(s => s.viewSelectionMode)
  const selectedIpAgentIndex = useAppState(s => s.selectedIpAgentIndex)

  const [localSelecting, setLocalSelecting] = useState(false)

  const tasks = rawTasks as Record<string, TaskState>

  const runningTeammates = useMemo(
    () => getRunningTeammatesSorted(tasks),
    [tasks],
  )

  const backgroundTasks = useMemo(
    () =>
      Object.values(tasks).filter(
        t => isBackgroundTask(t) || isPanelAgentTask(t),
      ),
    [tasks],
  )

  const isInSelectionMode =
    localSelecting || viewSelectionMode === 'selecting-agent'

  const setSelectedIndex = useCallback(
    (index: number) => {
      setAppState(prev =>
        prev.selectedIpAgentIndex === index
          ? prev
          : { ...prev, selectedIpAgentIndex: index },
      )
    },
    [setAppState],
  )

  const enterSelectionMode = useCallback(() => {
    setLocalSelecting(true)
    setAppState(prev => ({
      ...prev,
      viewSelectionMode: 'selecting-agent',
    }))
  }, [setAppState])

  const exitSelectionMode = useCallback(() => {
    setLocalSelecting(false)
    setAppState(prev => ({
      ...prev,
      viewSelectionMode:
        prev.viewingAgentTaskId !== undefined ? 'viewing-agent' : 'none',
    }))
  }, [setAppState])

  const handleKeyEvent = useCallback(
    (e: KeyboardEvent): boolean => {
      if (isDisabled) {
        return false
      }

      const totalTeammatePills = runningTeammates.length + 1 // 0 = @main, 1..N = teammates

      // Shift+Up / Shift+Down cycles directly across @main and running teammates
      if (e.key.shift && (e.key.upArrow || e.key.downArrow)) {
        if (runningTeammates.length === 0) {
          return false
        }
        const currentViewIdx =
          viewingAgentTaskId === undefined
            ? 0
            : runningTeammates.findIndex(t => t.id === viewingAgentTaskId) + 1
        const delta = e.key.downArrow ? 1 : -1
        const nextIdx =
          (currentViewIdx + delta + totalTeammatePills) % totalTeammatePills

        setSelectedIndex(nextIdx)
        if (nextIdx === 0) {
          exitTeammateView(setAppState)
        } else {
          const target = runningTeammates[nextIdx - 1]
          if (target) {
            enterTeammateView(target.id, setAppState)
          }
        }
        e.preventDefault()
        return true
      }

      // Escape exits selection mode first, or exits teammate transcript view
      if (e.key.escape) {
        if (isInSelectionMode) {
          exitSelectionMode()
          e.preventDefault()
          return true
        }
        if (viewingAgentTaskId !== undefined && isInputEmpty) {
          exitTeammateView(setAppState)
          e.preventDefault()
          return true
        }
        return false
      }

      // Down arrow when idle + empty input opens dialog or enters teammate selection
      if (!isInSelectionMode) {
        if (
          e.key.downArrow &&
          isInputEmpty &&
          backgroundTasks.length > 0
        ) {
          if (runningTeammates.length > 0) {
            enterSelectionMode()
          } else {
            onOpenDialog?.()
          }
          e.preventDefault()
          return true
        }
        return false
      }

      // Selection mode active
      if (runningTeammates.length > 0) {
        if (e.key.upArrow || e.key.leftArrow) {
          const prevIdx =
            (selectedIpAgentIndex - 1 + totalTeammatePills) %
            totalTeammatePills
          setSelectedIndex(prevIdx)
          e.preventDefault()
          return true
        }
        if (e.key.downArrow || e.key.rightArrow) {
          const nextIdx = (selectedIpAgentIndex + 1) % totalTeammatePills
          setSelectedIndex(nextIdx)
          e.preventDefault()
          return true
        }
        if (e.key.return || e.input === 'f') {
          if (selectedIpAgentIndex === 0) {
            exitTeammateView(setAppState)
          } else {
            const target = runningTeammates[selectedIpAgentIndex - 1]
            if (target) {
              enterTeammateView(target.id, setAppState)
            }
          }
          setLocalSelecting(false)
          e.preventDefault()
          return true
        }
        if ((e.input === 'k' || e.input === 'x') && selectedIpAgentIndex > 0) {
          const target = runningTeammates[selectedIpAgentIndex - 1]
          if (target) {
            void stopTask(target.id, () => store.getState(), setAppState)
          }
          e.preventDefault()
          return true
        }
      } else if (e.key.return) {
        exitSelectionMode()
        onOpenDialog?.()
        e.preventDefault()
        return true
      }

      return false
    },
    [
      backgroundTasks.length,
      enterSelectionMode,
      exitSelectionMode,
      isDisabled,
      isInSelectionMode,
      isInputEmpty,
      onOpenDialog,
      runningTeammates,
      selectedIpAgentIndex,
      setAppState,
      setSelectedIndex,
      store,
      viewingAgentTaskId,
    ],
  )

  useInput(
    (input, key, inputEvent) => {
      const kbEvent = new KeyboardEvent('keydown', input, key)
      if (handleKeyEvent(kbEvent)) {
        inputEvent.stopImmediatePropagation()
      }
    },
    { isActive: !isDisabled },
  )

  return {
    isInSelectionMode,
    selectedIndex: selectedIpAgentIndex,
    setSelectedIndex,
    enterSelectionMode,
    exitSelectionMode,
    handleKeyEvent,
  }
}
