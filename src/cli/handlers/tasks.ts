/**
 * Non-interactive CLI task CRUD handlers (`copilot task <subcommand>`),
 * backed by the lockfile-protected shared task board (`../../utilities/tasks.js`).
 */

import { jsonStringify } from '../../utilities/slow_operations.js'
import {
  createTaskItem,
  deleteTaskItem,
  getTaskItem,
  getTaskListId,
  getTasksDir,
  listTaskItems,
  type TaskItem,
  type TaskItemStatus,
  updateTaskItem,
  type UpdateTaskItemInput,
} from '../../utilities/tasks.js'

export interface TaskCreateCliOptions {
  description?: string
  owner?: string
  status?: TaskItemStatus
  blocks?: string[]
  blockedBy?: string[]
  listId?: string
  json?: boolean
  silent?: boolean
}

export interface TaskListCliOptions {
  status?: string
  owner?: string
  listId?: string
  json?: boolean
  silent?: boolean
}

export interface TaskGetCliOptions {
  listId?: string
  json?: boolean
  silent?: boolean
}

export interface TaskUpdateCliOptions {
  subject?: string
  description?: string
  status?: TaskItemStatus
  owner?: string
  clearOwner?: boolean
  addBlocks?: string[]
  addBlockedBy?: string[]
  removeBlocks?: string[]
  removeBlockedBy?: string[]
  listId?: string
  json?: boolean
  silent?: boolean
}

export interface TaskDeleteCliOptions {
  listId?: string
  json?: boolean
  silent?: boolean
}

export interface TaskDirCliOptions {
  listId?: string
  silent?: boolean
}

function resolveListId(listId?: string): string {
  const trimmed = listId?.trim()
  return trimmed && trimmed.length > 0 ? trimmed : getTaskListId()
}

function emitOutput(formatted: string, silent?: boolean): string {
  if (!silent) {
    const withNewline = formatted.endsWith('\n') ? formatted : `${formatted}\n`
    process.stdout.write(withNewline)
  }
  return formatted
}

function formatTaskSummaryLine(task: TaskItem): string {
  const parts: string[] = [`#${task.id}`, `[${task.status}]`, task.subject]
  if (task.owner) {
    parts.push(`(@${task.owner})`)
  }
  if (task.blockedBy.length > 0) {
    parts.push(`(blocked by: ${task.blockedBy.join(', ')})`)
  }
  return parts.join(' ')
}

function formatTaskDetails(task: TaskItem): string {
  const lines: string[] = [
    `Task #${task.id}: ${task.subject}`,
    `Status: ${task.status}`,
    `Owner: ${task.owner ?? 'unassigned'}`,
    `Description: ${task.description || '(none)'}`,
  ]
  if (task.blocks.length > 0) {
    lines.push(`Blocks: ${task.blocks.join(', ')}`)
  }
  if (task.blockedBy.length > 0) {
    lines.push(`Blocked by: ${task.blockedBy.join(', ')}`)
  }
  return lines.join('\n')
}

export async function taskCreateHandler(
  subject: string,
  opts?: TaskCreateCliOptions,
): Promise<string> {
  const trimmedSubject = subject.trim()
  if (!trimmedSubject) {
    throw new Error('Task subject must not be empty.')
  }
  const listId = resolveListId(opts?.listId)
  const created = await createTaskItem(
    listId,
    {
      subject: trimmedSubject,
      description: opts?.description ?? '',
      owner: opts?.owner,
      status: opts?.status ?? 'pending',
      blocks: opts?.blocks,
      blockedBy: opts?.blockedBy,
    },
    { runHooks: false },
  )

  const formatted = opts?.json
    ? jsonStringify(created, null, 2)
    : `Created task #${created.id}: ${created.subject} [${created.status}]`
  return emitOutput(formatted, opts?.silent)
}

export async function taskListHandler(
  opts?: TaskListCliOptions,
): Promise<string> {
  const listId = resolveListId(opts?.listId)
  const allTasks = await listTaskItems(listId)
  const filtered = allTasks.filter(item => {
    if (opts?.status && item.status !== opts.status) {
      return false
    }
    if (opts?.owner && item.owner !== opts.owner) {
      return false
    }
    return true
  })

  const formatted = opts?.json
    ? jsonStringify(filtered, null, 2)
    : filtered.length === 0
      ? 'No tasks found.'
      : filtered.map(formatTaskSummaryLine).join('\n')
  return emitOutput(formatted, opts?.silent)
}

export async function taskGetHandler(
  taskId: string,
  opts?: TaskGetCliOptions,
): Promise<string> {
  const listId = resolveListId(opts?.listId)
  const item = await getTaskItem(listId, taskId)
  if (!item) {
    throw new Error(`Task "${taskId}" not found in list "${listId}".`)
  }

  const formatted = opts?.json
    ? jsonStringify(item, null, 2)
    : formatTaskDetails(item)
  return emitOutput(formatted, opts?.silent)
}

export async function taskUpdateHandler(
  taskId: string,
  opts?: TaskUpdateCliOptions,
): Promise<string> {
  const listId = resolveListId(opts?.listId)
  const updates: UpdateTaskItemInput = {
    ...(opts?.subject !== undefined ? { subject: opts.subject } : {}),
    ...(opts?.description !== undefined
      ? { description: opts.description }
      : {}),
    ...(opts?.status !== undefined ? { status: opts.status } : {}),
    ...(opts?.clearOwner
      ? { owner: null }
      : opts?.owner !== undefined
        ? { owner: opts.owner }
        : {}),
    ...(opts?.addBlocks !== undefined ? { addBlocks: opts.addBlocks } : {}),
    ...(opts?.addBlockedBy !== undefined
      ? { addBlockedBy: opts.addBlockedBy }
      : {}),
    ...(opts?.removeBlocks !== undefined
      ? { removeBlocks: opts.removeBlocks }
      : {}),
    ...(opts?.removeBlockedBy !== undefined
      ? { removeBlockedBy: opts.removeBlockedBy }
      : {}),
  }

  const updated = await updateTaskItem(listId, taskId, updates, {
    runHooks: false,
  })
  if (!updated) {
    throw new Error(`Task "${taskId}" not found in list "${listId}".`)
  }

  const formatted = opts?.json
    ? jsonStringify(updated, null, 2)
    : `Updated task #${updated.id}: ${updated.subject} [${updated.status}]`
  return emitOutput(formatted, opts?.silent)
}

export async function taskDeleteHandler(
  taskId: string,
  opts?: TaskDeleteCliOptions,
): Promise<string> {
  const listId = resolveListId(opts?.listId)
  const deleted = await deleteTaskItem(listId, taskId)
  if (!deleted) {
    throw new Error(`Task "${taskId}" not found in list "${listId}".`)
  }

  const formatted = opts?.json
    ? jsonStringify({ deleted: true, id: taskId }, null, 2)
    : `Deleted task #${taskId}`
  return emitOutput(formatted, opts?.silent)
}

export async function taskDirHandler(
  opts?: TaskDirCliOptions,
): Promise<string> {
  const listId = resolveListId(opts?.listId)
  const dir = getTasksDir(listId)
  return emitOutput(dir, opts?.silent)
}
