/**
 * Command & working-directory lifecycle event dispatcher firing `CwdChanged`
 * hooks and refreshing `FileChanged` watch paths when CWD changes.
 */

import { executeCwdChangedHooks, executeFileChangedHooks } from './hooks.js'
import { updateFileChangedWatchPaths } from './hooks/file_changed_watcher.js'

export type CommandLifecycleState = 'started' | 'completed'

type CommandLifecycleListener = (
  uuid: string,
  state: CommandLifecycleState,
) => void

let lifecycleListener: CommandLifecycleListener | null = null

export function setCommandLifecycleListener(
  listener: CommandLifecycleListener | null,
): void {
  lifecycleListener = listener
}

export function notifyCommandLifecycle(
  uuid: string,
  state: CommandLifecycleState,
): void {
  lifecycleListener?.(uuid, state)
}

export async function notifyCwdChanged(
  oldCwd: string,
  newCwd: string,
): Promise<void> {
  if (oldCwd === newCwd) return
  const result = await executeCwdChangedHooks({ oldCwd, newCwd })
  if (result.watchPaths.length > 0) {
    updateFileChangedWatchPaths(result.watchPaths, (filePath, event) => {
      void executeFileChangedHooks({ filePath, event })
    })
  }
}
