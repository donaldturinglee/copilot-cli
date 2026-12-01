/**
 * Headless kill helpers for `LocalShellTask` (`killTask`, `killShellTasks`,
 * `killShellTasksForAgent`).
 */

import type { AppState } from '../../state/app_state_store.js'
import type { SetAppState } from '../../task.js'
import type { AgentId } from '../../types/ids.js'
import { logForDebugging } from '../../utilities/debug.js'
import { logError } from '../../utilities/log.js'
import { dequeue } from '../../utilities/message_queue_manager.js'
import { evictTaskOutput } from '../../utilities/task/disk_output.js'
import {
  notifyTaskTerminalOnce,
  updateTaskState,
} from '../../utilities/task/framework.js'
import {
  type BashTaskKind,
  isLocalShellTask,
  type LocalShellTaskState,
} from './guards.js'

export interface KillShellTaskOptions {
  /**
   * Whether to enqueue a `<task-notification>` for backgrounded shell tasks.
   * Defaults to `true`. Set `false` during session/subagent teardown.
   */
  notify?: boolean
}

export function killTask(
  taskId: string,
  setAppState: SetAppState,
  options?: KillShellTaskOptions,
): void {
  const shouldNotify = options?.notify !== false
  let didKill = false
  let wasBackgrounded = false
  let description = taskId
  let toolUseId: string | undefined
  let outputFile: string | undefined
  let kind: BashTaskKind | undefined
  let cleanupFn: (() => void) | undefined
  let cleanupTimeoutId: ReturnType<typeof setTimeout> | undefined

  updateTaskState<LocalShellTaskState>(taskId, setAppState, task => {
    if (
      !isLocalShellTask(task) ||
      (task.status !== 'running' && task.status !== 'pending')
    ) {
      return task
    }

    didKill = true
    wasBackgrounded = task.isBackgrounded
    description = task.description
    toolUseId = task.toolUseId
    outputFile = task.outputFile
    kind = task.kind
    cleanupFn = task.unregisterCleanup
    cleanupTimeoutId = task.cleanupTimeoutId

    try {
      logForDebugging(`LocalShellTask ${taskId} kill requested`)
      task.abortController?.abort()
      task.shellCommand?.kill()
      task.shellCommand?.cleanup()
    } catch (error) {
      logError(error)
    }

    return {
      ...task,
      status: 'killed',
      ...(shouldNotify && wasBackgrounded ? {} : { notified: true }),
      shellCommand: null,
      abortController: undefined,
      unregisterCleanup: undefined,
      cleanupTimeoutId: undefined,
      endTime: Date.now(),
    }
  })

  cleanupFn?.()
  if (cleanupTimeoutId) {
    clearTimeout(cleanupTimeoutId)
  }

  if (!didKill) {
    return
  }

  if (shouldNotify && wasBackgrounded) {
    const summary =
      kind === 'monitor'
        ? `Monitor "${description}" stopped`
        : `Background command "${description}" was stopped`
    notifyTaskTerminalOnce({
      taskId,
      taskType: 'local_bash',
      status: 'killed',
      description,
      summary,
      toolUseId,
      outputFile,
      setAppState,
    })
  }

  void evictTaskOutput(taskId)
}

export const killShellTask = killTask

/**
 * Kills all running `local_bash` tasks in `AppState.tasks` (e.g., on session
 * exit or `/clear`), suppressing model-facing notifications.
 */
export function killShellTasks(
  getAppState: () => AppState,
  setAppState: SetAppState,
): void {
  const tasks = getAppState().tasks ?? {}
  for (const [taskId, task] of Object.entries(tasks)) {
    if (
      isLocalShellTask(task) &&
      (task.status === 'running' || task.status === 'pending')
    ) {
      killTask(taskId, setAppState, { notify: false })
    }
  }
}

/**
 * Kills all running `local_bash` tasks spawned by `agentId` when a subagent
 * exits and purges any queued notifications addressed to that agent.
 */
export function killShellTasksForAgent(
  agentId: AgentId,
  getAppState: () => AppState,
  setAppState: SetAppState,
): void {
  const tasks = getAppState().tasks ?? {}
  for (const [taskId, task] of Object.entries(tasks)) {
    if (
      isLocalShellTask(task) &&
      task.agentId === agentId &&
      (task.status === 'running' || task.status === 'pending')
    ) {
      logForDebugging(
        `killShellTasksForAgent: killing orphaned shell task ${taskId} (agent ${agentId} exiting)`,
      )
      killTask(taskId, setAppState, { notify: false })
    }
  }
  while (dequeue(cmd => cmd.agentId === agentId) !== undefined) {
    // Drain queued notifications belonging to the exiting subagent
  }
}
