/**
 * Shared logic for stopping a running background task (`stopTask`), dispatching
 * via `getTaskByType` with fallback to `abortController?.abort()`, updating
 * task status to `'killed'`, and invoking `notifyTaskTerminalOnce`.
 */

import type { AppState } from '../state/app_state_store.js'
import {
  isTerminalTaskStatus,
  type SetAppState,
  type TaskStateBase,
} from '../task.js'
import { getTaskByType } from '../tasks.js'
import {
  notifyTaskTerminalOnce,
  updateTaskState,
} from '../utilities/task/framework.js'
import { isLocalShellTask } from './local_shell_task/guards.js'

export class StopTaskError extends Error {
  constructor(
    message: string,
    public readonly code: 'not_found' | 'not_running' | 'unsupported_type',
  ) {
    super(message)
    this.name = 'StopTaskError'
  }
}

export type StopTaskContext = {
  getAppState: () => AppState
  setAppState: SetAppState
}

export type StopTaskResult = {
  taskId: string
  taskType: string
  command: string | undefined
}

export async function stopTask(
  taskId: string,
  context: StopTaskContext,
): Promise<StopTaskResult>
export async function stopTask(
  taskId: string,
  getAppState: () => AppState,
  setAppState: SetAppState,
): Promise<StopTaskResult>
export async function stopTask(
  taskId: string,
  contextOrGetAppState: StopTaskContext | (() => AppState),
  maybeSetAppState?: SetAppState,
): Promise<StopTaskResult> {
  const getAppState =
    typeof contextOrGetAppState === 'function'
      ? contextOrGetAppState
      : contextOrGetAppState.getAppState
  const setAppState =
    typeof contextOrGetAppState === 'function'
      ? maybeSetAppState!
      : contextOrGetAppState.setAppState

  const appState = getAppState()
  const rawTaskEntry = appState.tasks?.[taskId]

  if (!rawTaskEntry) {
    throw new StopTaskError(`No task found with ID: ${taskId}`, 'not_found')
  }

  const rawTask = rawTaskEntry as unknown as TaskStateBase & {
    abortController?: AbortController
  }

  if (rawTask.status !== 'running' && rawTask.status !== 'pending') {
    throw new StopTaskError(
      `Task ${taskId} is not running (status: ${rawTask.status})`,
      'not_running',
    )
  }

  const description =
    typeof rawTask.description === 'string' && rawTask.description.length > 0
      ? rawTask.description
      : taskId
  const toolUseId =
    typeof rawTask.toolUseId === 'string' ? rawTask.toolUseId : undefined
  const outputFile =
    typeof rawTask.outputFile === 'string' ? rawTask.outputFile : undefined
  const command = isLocalShellTask(rawTask) ? rawTask.command : description

  const taskImpl = getTaskByType(rawTask.type)
  if (taskImpl) {
    await taskImpl.kill(taskId, setAppState)
  } else {
    rawTask.abortController?.abort()
  }

  // Ensure task status transitions to 'killed' if the handler or fallback did not already mark it terminal
  updateTaskState(taskId, setAppState, current => {
    const typedCurrent = current as unknown as TaskStateBase & {
      abortController?: AbortController
    }
    if (isTerminalTaskStatus(typedCurrent.status)) {
      return current
    }
    return {
      ...current,
      status: 'killed',
      endTime: Date.now(),
      abortController: undefined,
    }
  })

  // Atomically mark notified and enqueue `<task-notification>` at most once.
  // If `taskImpl.kill` already notified (or suppressed notification on UI-only
  // DreamTask by setting `notified: true`), `notifyTaskTerminalOnce` is a safe no-op.
  const summary = isLocalShellTask(rawTask)
    ? `Background command "${description}" was stopped`
    : `Task "${description}" was stopped`

  notifyTaskTerminalOnce({
    taskId,
    taskType: rawTask.type,
    status: 'killed',
    description,
    summary,
    toolUseId,
    outputFile,
    setAppState,
  })

  // Keep reference to TaskStateBase for structural parity
  const verifiedBase: Pick<TaskStateBase, 'id' | 'type'> = {
    id: rawTask.id,
    type: rawTask.type,
  }

  return {
    taskId: verifiedBase.id,
    taskType: verifiedBase.type,
    command,
  }
}
