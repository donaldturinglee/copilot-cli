/**
 * Unified background task state lifecycle helpers: registration, atomic state
 * updates, 1s delta polling, TOCTOU-safe offset/eviction commits, and
 * atomically deduplicated `<task-notification>` enqueueing.
 */

import {
  OUTPUT_FILE_TAG,
  STATUS_TAG,
  SUMMARY_TAG,
  TASK_ID_TAG,
  TASK_NOTIFICATION_TAG,
  TASK_TYPE_TAG,
  TOOL_USE_ID_TAG,
} from '../../constants/xml.js'
import type { AppState } from '../../state/app_state_store.js'
import {
  isTerminalTaskStatus,
  type SetAppState,
  type TaskStatus,
  type TaskType,
} from '../../task.js'
import type { TaskState } from '../../types/forward.js'
import { enqueuePendingNotification } from '../message_queue_manager.js'
import { enqueueSdkEvent } from '../sdk_event_queue.js'
import { getTaskOutputDelta, getTaskOutputPath } from './disk_output.js'

export const POLL_INTERVAL_MS = 1000
export const STOPPED_DISPLAY_MS = 3_000
export const PANEL_GRACE_MS = 30_000

export interface TaskAttachment {
  type: 'task_status'
  taskId: string
  toolUseId?: string
  taskType: TaskType
  status: TaskStatus
  description: string
  deltaSummary: string | null
}

/**
 * Atomically updates `taskId` inside `AppState.tasks`, returning `prev`
 * unchanged if the task is absent or `updater` returns the identical reference.
 */
export function updateTaskState<T extends TaskState>(
  taskId: string,
  setAppState: SetAppState,
  updater: (task: T) => T,
): void {
  setAppState(prev => {
    const task = prev.tasks?.[taskId] as T | undefined
    if (!task) {
      return prev
    }
    const updated = updater(task)
    if (updated === task) {
      return prev
    }
    return {
      ...prev,
      tasks: {
        ...prev.tasks,
        [taskId]: updated,
      },
    }
  })
}

/**
 * Registers a task in `AppState.tasks` (preserving UI-retained transcript state
 * across agent resume replacements) and emits `system/task_started`.
 */
export function registerTask(task: TaskState, setAppState: SetAppState): void {
  let isReplacement = false
  setAppState(prev => {
    const existing = prev.tasks[task.id]
    isReplacement = existing !== undefined
    const merged: TaskState =
      existing && 'retain' in existing
        ? ({
            ...task,
            retain: existing.retain,
            startTime: existing.startTime ?? task.startTime,
            messages: existing.messages,
            diskLoaded: existing.diskLoaded,
            pendingMessages: existing.pendingMessages,
          } as TaskState)
        : task
    return { ...prev, tasks: { ...prev.tasks, [task.id]: merged } }
  })

  if (isReplacement) return

  enqueueSdkEvent({
    type: 'system',
    subtype: 'task_started',
    task_id: task.id,
    tool_use_id:
      typeof task.toolUseId === 'string' ? task.toolUseId : undefined,
    description: task.description ?? '',
    task_type: task.type,
    workflow_name:
      typeof task.workflowName === 'string' ? task.workflowName : undefined,
    prompt: typeof task.prompt === 'string' ? task.prompt : undefined,
  })
}

/**
 * Eagerly evicts a terminal, already-notified task from `AppState.tasks` unless
 * held open by the UI panel grace window (`retain` / `evictAfter`).
 */
export function evictTerminalTask(
  taskId: string,
  setAppState: SetAppState,
): void {
  setAppState(prev => {
    const task = prev.tasks?.[taskId]
    if (!task) return prev
    if (!isTerminalTaskStatus(task.status)) return prev
    if (!task.notified) return prev
    if (
      'retain' in task &&
      ((task.evictAfter as number | undefined) ?? Infinity) > Date.now()
    ) {
      return prev
    }
    const { [taskId]: _removed, ...remainingTasks } = prev.tasks
    return { ...prev, tasks: remainingTasks }
  })
}

/**
 * Returns all currently running tasks in `state`.
 */
export function getRunningTasks(state: AppState): TaskState[] {
  const tasks = state.tasks ?? {}
  return Object.values(tasks).filter(task => task.status === 'running')
}

/**
 * Atomically marks `taskId` as `notified: true` and enqueues a `<task-notification>`
 * XML payload **at most once**, preventing duplicate completion/kill delivery.
 */
export function notifyTaskTerminalOnce(params: {
  taskId: string
  taskType: TaskType
  status: TaskStatus
  description: string
  summary?: string
  toolUseId?: string
  outputFile?: string
  worktreePath?: string
  worktreeBranch?: string
  setAppState: SetAppState
}): boolean {
  let claimed = false
  params.setAppState(prev => {
    const existing = prev.tasks?.[params.taskId]
    if (existing) {
      if (existing.notified) {
        return prev
      }
      claimed = true
      return {
        ...prev,
        tasks: {
          ...prev.tasks,
          [params.taskId]: { ...existing, notified: true },
        },
      }
    }
    claimed = true
    return prev
  })

  if (!claimed) {
    return false
  }

  const outputPath = params.outputFile ?? getTaskOutputPath(params.taskId)
  const summaryText =
    params.summary ??
    `Task "${params.description}" ${getStatusText(params.status)}`
  const toolUseIdLine = params.toolUseId
    ? `\n<${TOOL_USE_ID_TAG}>${params.toolUseId}</${TOOL_USE_ID_TAG}>`
    : ''
  const worktreeBlock =
    params.worktreePath || params.worktreeBranch
      ? `\n<worktree>${params.worktreePath ? `<worktreePath>${params.worktreePath}</worktreePath>` : ''}${params.worktreeBranch ? `<worktreeBranch>${params.worktreeBranch}</worktreeBranch>` : ''}</worktree>`
      : ''

  const xml = `<${TASK_NOTIFICATION_TAG}>
<${TASK_ID_TAG}>${params.taskId}</${TASK_ID_TAG}>${toolUseIdLine}
<${TASK_TYPE_TAG}>${params.taskType}</${TASK_TYPE_TAG}>
<${OUTPUT_FILE_TAG}>${outputPath}</${OUTPUT_FILE_TAG}>
<${STATUS_TAG}>${params.status}</${STATUS_TAG}>
<${SUMMARY_TAG}>${summaryText}</${SUMMARY_TAG}>${worktreeBlock}
</${TASK_NOTIFICATION_TAG}>`

  const sdkStatus: 'completed' | 'failed' | 'stopped' =
    params.status === 'completed'
      ? 'completed'
      : params.status === 'failed'
        ? 'failed'
        : 'stopped'

  enqueuePendingNotification({ value: xml, mode: 'task-notification' })
  enqueueSdkEvent({
    type: 'system',
    subtype: 'task_notification',
    task_id: params.taskId,
    tool_use_id: params.toolUseId,
    status: sdkStatus,
    output_file: outputPath,
    summary: summaryText,
  })
  return true
}

/**
 * Scans running/terminal tasks to compute output byte-offset advances and
 * terminal garbage-collection candidates without clobbering concurrent state updates.
 */
export async function generateTaskAttachments(state: AppState): Promise<{
  attachments: TaskAttachment[]
  updatedTaskOffsets: Record<string, number>
  evictedTaskIds: string[]
}> {
  const attachments: TaskAttachment[] = []
  const updatedTaskOffsets: Record<string, number> = {}
  const evictedTaskIds: string[] = []
  const tasks = state.tasks ?? {}

  for (const taskState of Object.values(tasks)) {
    const notified = Boolean(taskState.notified)
    if (notified) {
      if (isTerminalTaskStatus(taskState.status)) {
        evictedTaskIds.push(taskState.id)
        continue
      }
      if (taskState.status === 'pending') {
        continue
      }
    }

    if (taskState.status === 'running') {
      const currentOffset =
        typeof taskState.outputOffset === 'number' ? taskState.outputOffset : 0
      const delta = await getTaskOutputDelta(taskState.id, currentOffset)
      if (delta.content) {
        updatedTaskOffsets[taskState.id] = delta.newOffset
      }
    }
  }

  return { attachments, updatedTaskOffsets, evictedTaskIds }
}

/**
 * Applies offset advances and terminal evictions against fresh `prev.tasks`.
 */
export function applyTaskOffsetsAndEvictions(
  setAppState: SetAppState,
  updatedTaskOffsets: Record<string, number>,
  evictedTaskIds: string[],
): void {
  const offsetIds = Object.keys(updatedTaskOffsets)
  if (offsetIds.length === 0 && evictedTaskIds.length === 0) {
    return
  }
  setAppState(prev => {
    let changed = false
    const newTasks = { ...prev.tasks }
    for (const id of offsetIds) {
      const fresh = newTasks[id]
      if (fresh?.status === 'running') {
        newTasks[id] = { ...fresh, outputOffset: updatedTaskOffsets[id]! }
        changed = true
      }
    }
    for (const id of evictedTaskIds) {
      const fresh = newTasks[id]
      if (!fresh || !isTerminalTaskStatus(fresh.status) || !fresh.notified) {
        continue
      }
      if (
        'retain' in fresh &&
        ((fresh.evictAfter as number | undefined) ?? Infinity) > Date.now()
      ) {
        continue
      }
      delete newTasks[id]
      changed = true
    }
    return changed ? { ...prev, tasks: newTasks } : prev
  })
}

/**
 * Polls all active tasks once, updating output offsets and evicting consumed terminal tasks.
 */
export async function pollTasks(
  getAppState: () => AppState,
  setAppState: SetAppState,
): Promise<void> {
  const state = getAppState()
  const { attachments, updatedTaskOffsets, evictedTaskIds } =
    await generateTaskAttachments(state)
  applyTaskOffsetsAndEvictions(setAppState, updatedTaskOffsets, evictedTaskIds)
  for (const attachment of attachments) {
    notifyTaskTerminalOnce({
      taskId: attachment.taskId,
      taskType: attachment.taskType,
      status: attachment.status,
      description: attachment.description,
      toolUseId: attachment.toolUseId,
      setAppState,
    })
  }
}

function getStatusText(status: TaskStatus): string {
  switch (status) {
    case 'completed':
      return 'completed successfully'
    case 'failed':
      return 'failed'
    case 'killed':
      return 'was stopped'
    case 'running':
      return 'is running'
    case 'pending':
      return 'is pending'
    default:
      return status
  }
}
