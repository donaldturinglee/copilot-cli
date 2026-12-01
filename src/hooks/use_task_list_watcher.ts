import { useEffect } from 'react'
import chokidar from 'chokidar'
import {
  getTasksDir,
  getTaskListId,
  notifyTasksUpdated,
} from '../utilities/tasks.js'

/**
 * Watches `~/.copilot/tasks/<taskListId>` for external multi-process teammate
 * task edits and triggers `notifyTasksUpdated()`.
 */
export function useTaskListWatcher(
  enabled = true,
  explicitTaskListId?: string,
): void {
  useEffect(() => {
    if (!enabled) return
    const dir = getTasksDir(explicitTaskListId ?? getTaskListId())
    const watcher = chokidar.watch(dir, {
      ignoreInitial: true,
      persistent: false,
      awaitWriteFinish: { stabilityThreshold: 60, pollInterval: 20 },
    })
    const onChange = () => notifyTasksUpdated()
    watcher.on('add', onChange).on('change', onChange).on('unlink', onChange)
    return () => {
      void watcher.close()
    }
  }, [enabled, explicitTaskListId])
}
