import { useEffect } from 'react'
import { useAppState, useSetAppState } from '../state/app_state.js'
import { exitTeammateView } from '../state/teammate_view_helpers.js'
import { isTerminalTaskStatus } from '../task.js'

/**
 * Automatically returns the TUI from teammate inspection mode to the leader view
 * when the viewed in-process teammate task terminates or is evicted.
 */
export function useTeammateViewAutoExit(): void {
  const viewingTaskId = useAppState(s => s.viewingAgentTaskId)
  const viewingTask = useAppState(s =>
    s.viewingAgentTaskId ? s.tasks[s.viewingAgentTaskId] : undefined,
  )
  const setAppState = useSetAppState()

  useEffect(() => {
    if (!viewingTaskId) return
    if (!viewingTask || isTerminalTaskStatus(viewingTask.status)) {
      exitTeammateView(setAppState)
    }
  }, [viewingTaskId, viewingTask, setAppState])
}
