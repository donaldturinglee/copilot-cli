/**
 * Lockfile-protected Shared Task Board (`~/.copilot/tasks/<taskListId>/`):
 * - Monotonic `.highwatermark` ID counter preventing ID reuse after delete/reset
 * - Bidirectional `blocks` / `blockedBy` dependency graph maintenance
 * - Atomic `claimTaskItem` preventing double-claims and enforcing blocker resolution
 * - `TaskCreated` and `TaskCompleted` lifecycle hook invocation via `hooks.ts`
 */

import { mkdir, readdir, readFile, unlink, writeFile } from 'fs/promises'
import { join } from 'path'
import { z } from 'zod/v4'
import {
  getIsNonInteractiveSession,
  getSessionId,
} from '../bootstrap/state.js'
import type { ToolUseContext } from '../tool.js'
import type { PermissionMode } from '../types/permissions.js'
import { isAgentSwarmsEnabled } from './agent_swarms_enabled.js'
import { uniq } from './array.js'
import { logForDebugging } from './debug.js'
import {
  getClaudeConfigHomeDir,
  getTeamsDir,
  isEnvTruthy,
} from './env_utils.js'
import { errorMessage, getErrnoCode } from './errors.js'
import {
  executeTaskCompletedHooks,
  executeTaskCreatedHooks,
} from './hooks.js'
import { lazySchema } from './lazy_schema.js'
import * as lockfile from './lockfile.js'
import { logError } from './log.js'
import { createSignal } from './signal.js'
import { jsonParse, jsonStringify } from './slow_operations.js'
import { getAgentName, getTeamName } from './teammate.js'
import { getTeammateContext } from './teammate_context.js'

const tasksUpdated = createSignal()

let leaderTeamName: string | undefined

export function setLeaderTeamName(teamName: string): void {
  if (leaderTeamName === teamName) return
  leaderTeamName = teamName
  notifyTasksUpdated()
}

export function clearLeaderTeamName(): void {
  if (leaderTeamName === undefined) return
  leaderTeamName = undefined
  notifyTasksUpdated()
}

export function getLeaderTeamName(): string | undefined {
  return leaderTeamName
}

export const onTasksUpdated = tasksUpdated.subscribe

export function notifyTasksUpdated(): void {
  try {
    tasksUpdated.emit()
  } catch {
    // Listener failures must never cause task mutations to fail.
  }
}

export const TASK_STATUSES = ['pending', 'in_progress', 'completed'] as const

export const TaskStatusSchema = lazySchema(() =>
  z.enum(['pending', 'in_progress', 'completed']),
)
export type TaskItemStatus = z.infer<ReturnType<typeof TaskStatusSchema>>
export type TaskStatus = TaskItemStatus

export const TaskSchema = lazySchema(() =>
  z.object({
    id: z.string(),
    subject: z.string(),
    description: z.string(),
    activeForm: z.string().optional(),
    owner: z.string().optional(),
    status: TaskStatusSchema(),
    blocks: z.array(z.string()),
    blockedBy: z.array(z.string()),
    metadata: z.record(z.string(), z.unknown()).optional(),
  }),
)

export type TaskItem = z.infer<ReturnType<typeof TaskSchema>>
export type Task = TaskItem

export interface CreateTaskItemInput {
  subject: string
  description: string
  activeForm?: string
  owner?: string
  status?: TaskItemStatus
  blocks?: string[]
  blockedBy?: string[]
  metadata?: Record<string, unknown>
}

export interface UpdateTaskItemInput {
  subject?: string
  description?: string
  activeForm?: string
  owner?: string | null
  status?: TaskItemStatus
  blocks?: string[]
  blockedBy?: string[]
  addBlocks?: string[]
  addBlockedBy?: string[]
  removeBlocks?: string[]
  removeBlockedBy?: string[]
  metadata?: Record<string, unknown>
}

export interface TaskHookOptions {
  runHooks?: boolean
  teammateName?: string
  teamName?: string
  permissionMode?: PermissionMode
  toolUseContext?: ToolUseContext
}

const HIGH_WATER_MARK_FILE = '.highwatermark'

const LOCK_OPTIONS = {
  retries: {
    retries: 30,
    minTimeout: 5,
    maxTimeout: 100,
  },
}

export function getHighWaterMarkPath(taskListId: string): string {
  return join(getTasksDir(taskListId), HIGH_WATER_MARK_FILE)
}

export async function readHighWaterMark(taskListId: string): Promise<number> {
  const filePath = getHighWaterMarkPath(taskListId)
  try {
    const content = (await readFile(filePath, 'utf-8')).trim()
    const value = Number.parseInt(content, 10)
    return Number.isNaN(value) ? 0 : value
  } catch {
    return 0
  }
}

async function writeHighWaterMark(
  taskListId: string,
  value: number,
): Promise<void> {
  const filePath = getHighWaterMarkPath(taskListId)
  await writeFile(filePath, String(value), 'utf-8')
}

export function isTodoV2Enabled(): boolean {
  if (
    isEnvTruthy(process.env.COPILOT_CLI_ENABLE_TASKS) ||
    isEnvTruthy(process.env.CLAUDE_CODE_ENABLE_TASKS) ||
    isAgentSwarmsEnabled()
  ) {
    return true
  }
  return !getIsNonInteractiveSession()
}

export function sanitizePathComponent(input: string): string {
  return input.replace(/[^a-zA-Z0-9_-]/g, '-')
}

export function getTasksDir(taskListId: string): string {
  return join(
    getClaudeConfigHomeDir(),
    'tasks',
    sanitizePathComponent(taskListId),
  )
}

export function getTaskPath(taskListId: string, taskId: string): string {
  return join(getTasksDir(taskListId), `${sanitizePathComponent(taskId)}.json`)
}

export async function ensureTasksDir(taskListId: string): Promise<void> {
  const dir = getTasksDir(taskListId)
  try {
    await mkdir(dir, { recursive: true })
  } catch {
    // Directory already exists or will surface on subsequent file write
  }
}

function getTaskListLockPath(taskListId: string): string {
  return join(getTasksDir(taskListId), '.lock')
}

async function ensureTaskListLockFile(taskListId: string): Promise<string> {
  await ensureTasksDir(taskListId)
  const lockPath = getTaskListLockPath(taskListId)
  try {
    await writeFile(lockPath, '', { flag: 'wx' })
  } catch {
    // Already exists
  }
  return lockPath
}

async function withTaskListLock<T>(
  taskListId: string,
  fn: () => Promise<T>,
): Promise<T> {
  const lockPath = await ensureTaskListLockFile(taskListId)
  const release = await lockfile.lock(lockPath, LOCK_OPTIONS)
  try {
    return await fn()
  } finally {
    await release()
  }
}

async function findHighestTaskIdFromFiles(taskListId: string): Promise<number> {
  const dir = getTasksDir(taskListId)
  let files: string[]
  try {
    files = await readdir(dir)
  } catch {
    return 0
  }
  let highest = 0
  for (const file of files) {
    if (!file.endsWith('.json') || file.startsWith('.')) {
      continue
    }
    const parsedId = Number.parseInt(file.slice(0, -5), 10)
    if (!Number.isNaN(parsedId) && parsedId > highest) {
      highest = parsedId
    }
  }
  return highest
}

async function findHighestTaskId(taskListId: string): Promise<number> {
  const [fromFiles, fromMark] = await Promise.all([
    findHighestTaskIdFromFiles(taskListId),
    readHighWaterMark(taskListId),
  ])
  return Math.max(fromFiles, fromMark)
}

export function getTaskListId(): string {
  if (process.env.CLAUDE_CODE_TASK_LIST_ID) {
    return process.env.CLAUDE_CODE_TASK_LIST_ID
  }
  const teammateCtx = getTeammateContext()
  if (teammateCtx) {
    return teammateCtx.teamName
  }
  return getTeamName() || leaderTeamName || getSessionId()
}

export async function resetTaskList(taskListId: string): Promise<void> {
  const dir = getTasksDir(taskListId)
  await withTaskListLock(taskListId, async () => {
    const currentHighest = await findHighestTaskIdFromFiles(taskListId)
    if (currentHighest > 0) {
      const existingMark = await readHighWaterMark(taskListId)
      if (currentHighest > existingMark) {
        await writeHighWaterMark(taskListId, currentHighest)
      }
    }

    let files: string[]
    try {
      files = await readdir(dir)
    } catch {
      files = []
    }
    for (const file of files) {
      if (file.endsWith('.json') && !file.startsWith('.')) {
        try {
          await unlink(join(dir, file))
        } catch {
          // Ignore missing files
        }
      }
    }
    notifyTasksUpdated()
  })
}

async function writeTaskFileUnsafe(
  taskListId: string,
  task: TaskItem,
): Promise<void> {
  const filePath = getTaskPath(taskListId, task.id)
  await writeFile(filePath, jsonStringify(task, null, 2), 'utf-8')
}

export async function getTaskItem(
  taskListId: string,
  taskId: string,
): Promise<TaskItem | null> {
  const filePath = getTaskPath(taskListId, taskId)
  try {
    const content = await readFile(filePath, 'utf-8')
    const data = jsonParse(content) as { status?: string }
    if (process.env.USER_TYPE === 'ant') {
      if (data.status === 'open') data.status = 'pending'
      else if (data.status === 'resolved') data.status = 'completed'
      else if (
        data.status &&
        ['planning', 'implementing', 'reviewing', 'verifying'].includes(
          data.status,
        )
      ) {
        data.status = 'in_progress'
      }
    }
    const parsed = TaskSchema().safeParse(data)
    if (!parsed.success) {
      logForDebugging(
        `[Tasks] Task ${taskId} failed schema validation: ${parsed.error.message}`,
      )
      return null
    }
    return parsed.data
  } catch (error) {
    if (getErrnoCode(error) === 'ENOENT') {
      return null
    }
    logForDebugging(
      `[Tasks] Failed to read task ${taskId}: ${errorMessage(error)}`,
    )
    logError(error)
    return null
  }
}

export const getTask = getTaskItem

export async function listTaskItems(taskListId: string): Promise<TaskItem[]> {
  const dir = getTasksDir(taskListId)
  let files: string[]
  try {
    files = await readdir(dir)
  } catch {
    return []
  }
  const taskIds = files
    .filter(f => f.endsWith('.json') && !f.startsWith('.'))
    .map(f => f.slice(0, -5))
  const results = await Promise.all(
    taskIds.map(id => getTaskItem(taskListId, id)),
  )
  return results
    .filter((item): item is TaskItem => item !== null)
    .sort((a, b) => {
      const numA = Number.parseInt(a.id, 10)
      const numB = Number.parseInt(b.id, 10)
      if (!Number.isNaN(numA) && !Number.isNaN(numB)) {
        return numA - numB
      }
      return a.id.localeCompare(b.id)
    })
}

export const listTasks = listTaskItems

/**
 * Creates a task item under lock, updates `.highwatermark`, maintains
 * reciprocal `blocks`/`blockedBy` edges, and invokes `TaskCreated` hooks.
 */
export async function createTaskItem(
  taskListId: string,
  input: CreateTaskItemInput,
  options?: TaskHookOptions,
): Promise<TaskItem> {
  const created = await withTaskListLock(taskListId, async () => {
    const highestId = await findHighestTaskId(taskListId)
    const nextNumericId = highestId + 1
    const id = String(nextNumericId)
    await writeHighWaterMark(taskListId, nextNumericId)

    const initialBlocks = uniq((input.blocks ?? []).filter(tid => tid !== id))
    const initialBlockedBy = uniq(
      (input.blockedBy ?? []).filter(tid => tid !== id),
    )

    const task: TaskItem = {
      id,
      subject: input.subject,
      description: input.description,
      ...(input.activeForm !== undefined
        ? { activeForm: input.activeForm }
        : {}),
      ...(input.owner !== undefined ? { owner: input.owner } : {}),
      status: input.status ?? 'pending',
      blocks: initialBlocks,
      blockedBy: initialBlockedBy,
      ...(input.metadata !== undefined ? { metadata: input.metadata } : {}),
    }

    await writeTaskFileUnsafe(taskListId, task)

    // Maintain reciprocal dependency links if provided at creation
    for (const targetId of initialBlocks) {
      const target = await getTaskItem(taskListId, targetId)
      if (target && !target.blockedBy.includes(id)) {
        await writeTaskFileUnsafe(taskListId, {
          ...target,
          blockedBy: [...target.blockedBy, id],
        })
      }
    }
    for (const blockerId of initialBlockedBy) {
      const blocker = await getTaskItem(taskListId, blockerId)
      if (blocker && !blocker.blocks.includes(id)) {
        await writeTaskFileUnsafe(taskListId, {
          ...blocker,
          blocks: [...blocker.blocks, id],
        })
      }
    }

    notifyTasksUpdated()
    return task
  })

  if (options?.runHooks !== false) {
    const hookResult = await executeTaskCreatedHooks({
      taskId: created.id,
      taskSubject: created.subject,
      taskDescription: created.description,
      permissionMode: options?.permissionMode,
      toolUseContext: options?.toolUseContext,
    })
    if (hookResult.blockingErrors.length > 0) {
      await deleteTaskItem(taskListId, created.id)
      throw new Error(
        hookResult.blockingErrors.map(err => err.blockingError).join('\n'),
      )
    }
  }

  return created
}

/**
 * Backwards-compatible v1 helper returning the created task ID string.
 */
export async function createTask(
  taskListId: string,
  taskData: Omit<TaskItem, 'id'>,
  options?: TaskHookOptions,
): Promise<string> {
  const created = await createTaskItem(taskListId, taskData, {
    ...options,
    runHooks: options?.runHooks ?? false,
  })
  return created.id
}

/**
 * Updates a task item under lock, maintaining bidirectional `blocks`/`blockedBy`
 * edges and invoking `TaskCompleted` hooks on transition to `'completed'`.
 */
export async function updateTaskItem(
  taskListId: string,
  taskId: string,
  updates: UpdateTaskItemInput,
  options?: TaskHookOptions,
): Promise<TaskItem | null> {
  const preCheck = await getTaskItem(taskListId, taskId)
  if (!preCheck) {
    return null
  }

  if (
    updates.status === 'completed' &&
    preCheck.status !== 'completed' &&
    options?.runHooks !== false
  ) {
    const hookResult = await executeTaskCompletedHooks({
      taskId,
      taskSubject: updates.subject ?? preCheck.subject,
      taskDescription: updates.description ?? preCheck.description,
      teammateName: options?.teammateName ?? getAgentName(),
      teamName: options?.teamName ?? getTeamName(),
      permissionMode: options?.permissionMode,
      toolUseContext: options?.toolUseContext,
    })
    if (hookResult.blockingErrors.length > 0) {
      throw new Error(
        hookResult.blockingErrors.map(err => err.blockingError).join('\n'),
      )
    }
  }

  return withTaskListLock(taskListId, async () => {
    const existing = await getTaskItem(taskListId, taskId)
    if (!existing) {
      return null
    }

    let nextBlocks = updates.blocks ? [...updates.blocks] : [...existing.blocks]
    if (updates.addBlocks) {
      nextBlocks = uniq([...nextBlocks, ...updates.addBlocks])
    }
    if (updates.removeBlocks) {
      const removeSet = new Set(updates.removeBlocks)
      nextBlocks = nextBlocks.filter(id => !removeSet.has(id))
    }
    nextBlocks = uniq(nextBlocks.filter(id => id !== taskId))

    let nextBlockedBy = updates.blockedBy
      ? [...updates.blockedBy]
      : [...existing.blockedBy]
    if (updates.addBlockedBy) {
      nextBlockedBy = uniq([...nextBlockedBy, ...updates.addBlockedBy])
    }
    if (updates.removeBlockedBy) {
      const removeSet = new Set(updates.removeBlockedBy)
      nextBlockedBy = nextBlockedBy.filter(id => !removeSet.has(id))
    }
    nextBlockedBy = uniq(nextBlockedBy.filter(id => id !== taskId))

    let nextMetadata = existing.metadata
    if (updates.metadata !== undefined) {
      const merged: Record<string, unknown> = { ...(existing.metadata ?? {}) }
      for (const [key, value] of Object.entries(updates.metadata)) {
        if (value === null) {
          delete merged[key]
        } else {
          merged[key] = value
        }
      }
      nextMetadata = merged
    }

    const hasOwnerKey = 'owner' in updates
    const nextOwner = hasOwnerKey
      ? updates.owner ?? undefined
      : existing.owner

    const updated: TaskItem = {
      ...existing,
      id: taskId,
      subject: updates.subject ?? existing.subject,
      description: updates.description ?? existing.description,
      activeForm:
        'activeForm' in updates ? updates.activeForm : existing.activeForm,
      owner: nextOwner,
      status: updates.status ?? existing.status,
      blocks: nextBlocks,
      blockedBy: nextBlockedBy,
      ...(nextMetadata !== undefined ? { metadata: nextMetadata } : {}),
    }

    await writeTaskFileUnsafe(taskListId, updated)

    // Synchronize bidirectional dependency graph edges
    const addedBlocks = nextBlocks.filter(id => !existing.blocks.includes(id))
    const removedBlocks = existing.blocks.filter(
      id => !nextBlocks.includes(id),
    )
    const addedBlockedBy = nextBlockedBy.filter(
      id => !existing.blockedBy.includes(id),
    )
    const removedBlockedBy = existing.blockedBy.filter(
      id => !nextBlockedBy.includes(id),
    )

    for (const targetId of addedBlocks) {
      const target = await getTaskItem(taskListId, targetId)
      if (target && !target.blockedBy.includes(taskId)) {
        await writeTaskFileUnsafe(taskListId, {
          ...target,
          blockedBy: [...target.blockedBy, taskId],
        })
      }
    }
    for (const targetId of removedBlocks) {
      const target = await getTaskItem(taskListId, targetId)
      if (target && target.blockedBy.includes(taskId)) {
        await writeTaskFileUnsafe(taskListId, {
          ...target,
          blockedBy: target.blockedBy.filter(id => id !== taskId),
        })
      }
    }
    for (const blockerId of addedBlockedBy) {
      const blocker = await getTaskItem(taskListId, blockerId)
      if (blocker && !blocker.blocks.includes(taskId)) {
        await writeTaskFileUnsafe(taskListId, {
          ...blocker,
          blocks: [...blocker.blocks, taskId],
        })
      }
    }
    for (const blockerId of removedBlockedBy) {
      const blocker = await getTaskItem(taskListId, blockerId)
      if (blocker && blocker.blocks.includes(taskId)) {
        await writeTaskFileUnsafe(taskListId, {
          ...blocker,
          blocks: blocker.blocks.filter(id => id !== taskId),
        })
      }
    }

    notifyTasksUpdated()
    return updated
  })
}

export async function updateTask(
  taskListId: string,
  taskId: string,
  updates: Partial<Omit<TaskItem, 'id'>>,
  options?: TaskHookOptions,
): Promise<TaskItem | null> {
  return updateTaskItem(taskListId, taskId, updates, {
    ...options,
    runHooks: options?.runHooks ?? false,
  })
}

export async function deleteTaskItem(
  taskListId: string,
  taskId: string,
): Promise<boolean> {
  const filePath = getTaskPath(taskListId, taskId)
  try {
    return await withTaskListLock(taskListId, async () => {
      const numericId = Number.parseInt(taskId, 10)
      if (!Number.isNaN(numericId)) {
        const currentMark = await readHighWaterMark(taskListId)
        if (numericId > currentMark) {
          await writeHighWaterMark(taskListId, numericId)
        }
      }

      try {
        await unlink(filePath)
      } catch (error) {
        if (getErrnoCode(error) === 'ENOENT') {
          return false
        }
        throw error
      }

      const allTasks = await listTaskItems(taskListId)
      for (const item of allTasks) {
        const newBlocks = item.blocks.filter(id => id !== taskId)
        const newBlockedBy = item.blockedBy.filter(id => id !== taskId)
        if (
          newBlocks.length !== item.blocks.length ||
          newBlockedBy.length !== item.blockedBy.length
        ) {
          await writeTaskFileUnsafe(taskListId, {
            ...item,
            blocks: newBlocks,
            blockedBy: newBlockedBy,
          })
        }
      }

      notifyTasksUpdated()
      return true
    })
  } catch {
    return false
  }
}

export const deleteTask = deleteTaskItem

export async function blockTask(
  taskListId: string,
  fromTaskId: string,
  toTaskId: string,
): Promise<boolean> {
  if (fromTaskId === toTaskId) {
    return false
  }
  return withTaskListLock(taskListId, async () => {
    const [fromTask, toTask] = await Promise.all([
      getTaskItem(taskListId, fromTaskId),
      getTaskItem(taskListId, toTaskId),
    ])
    if (!fromTask || !toTask) {
      return false
    }

    if (!fromTask.blocks.includes(toTaskId)) {
      await writeTaskFileUnsafe(taskListId, {
        ...fromTask,
        blocks: [...fromTask.blocks, toTaskId],
      })
    }
    if (!toTask.blockedBy.includes(fromTaskId)) {
      await writeTaskFileUnsafe(taskListId, {
        ...toTask,
        blockedBy: [...toTask.blockedBy, fromTaskId],
      })
    }
    notifyTasksUpdated()
    return true
  })
}

export type ClaimTaskResult = {
  success: boolean
  reason?:
    | 'task_not_found'
    | 'already_claimed'
    | 'already_resolved'
    | 'blocked'
    | 'agent_busy'
  task?: TaskItem
  busyWithTasks?: string[]
  blockedByTasks?: string[]
}

export type ClaimTaskOptions = {
  checkAgentBusy?: boolean
}

export async function claimTaskItem(
  taskListId: string,
  taskId: string,
  claimantAgentId: string,
  options: ClaimTaskOptions = {},
): Promise<ClaimTaskResult> {
  const existingBeforeLock = await getTaskItem(taskListId, taskId)
  if (!existingBeforeLock) {
    return { success: false, reason: 'task_not_found' }
  }

  try {
    return await withTaskListLock(taskListId, async () => {
      const allTasks = await listTaskItems(taskListId)
      const task = allTasks.find(t => t.id === taskId)
      if (!task) {
        return { success: false, reason: 'task_not_found' }
      }

      if (task.owner && task.owner !== claimantAgentId) {
        return { success: false, reason: 'already_claimed', task }
      }

      if (task.status === 'completed') {
        return { success: false, reason: 'already_resolved', task }
      }

      const unresolvedTaskIds = new Set(
        allTasks.filter(t => t.status !== 'completed').map(t => t.id),
      )
      const blockedByTasks = task.blockedBy.filter(id =>
        unresolvedTaskIds.has(id),
      )
      if (blockedByTasks.length > 0) {
        return { success: false, reason: 'blocked', task, blockedByTasks }
      }

      if (options.checkAgentBusy) {
        const agentOpenTasks = allTasks.filter(
          t =>
            t.status !== 'completed' &&
            t.owner === claimantAgentId &&
            t.id !== taskId,
        )
        if (agentOpenTasks.length > 0) {
          return {
            success: false,
            reason: 'agent_busy',
            task,
            busyWithTasks: agentOpenTasks.map(t => t.id),
          }
        }
      }

      const updated: TaskItem = {
        ...task,
        owner: claimantAgentId,
      }
      await writeTaskFileUnsafe(taskListId, updated)
      notifyTasksUpdated()
      return { success: true, task: updated }
    })
  } catch (error) {
    logForDebugging(
      `[Tasks] Failed to claim task ${taskId}: ${errorMessage(error)}`,
    )
    logError(error)
    return { success: false, reason: 'task_not_found' }
  }
}

export const claimTask = claimTaskItem

export type TeamMember = {
  agentId: string
  name: string
  agentType?: string
}

export type AgentStatus = {
  agentId: string
  name: string
  agentType?: string
  status: 'idle' | 'busy'
  currentTasks: string[]
}

function sanitizeTeamName(name: string): string {
  return name.replace(/[^a-zA-Z0-9]/g, '-').toLowerCase()
}

async function readTeamMembers(
  teamName: string,
): Promise<{ leadAgentId: string; members: TeamMember[] } | null> {
  const teamFilePath = join(
    getTeamsDir(),
    sanitizeTeamName(teamName),
    'config.json',
  )
  try {
    const content = await readFile(teamFilePath, 'utf-8')
    const teamFile = jsonParse(content) as {
      leadAgentId: string
      members: TeamMember[]
    }
    return {
      leadAgentId: teamFile.leadAgentId,
      members: teamFile.members.map(m => ({
        agentId: m.agentId,
        name: m.name,
        agentType: m.agentType,
      })),
    }
  } catch (error) {
    if (getErrnoCode(error) === 'ENOENT') {
      return null
    }
    logForDebugging(
      `[Tasks] Failed to read team file for ${teamName}: ${errorMessage(error)}`,
    )
    return null
  }
}

export async function getAgentStatuses(
  teamName: string,
): Promise<AgentStatus[] | null> {
  const teamData = await readTeamMembers(teamName)
  if (!teamData) {
    return null
  }

  const taskListId = sanitizeTeamName(teamName)
  const allTasks = await listTaskItems(taskListId)
  const unresolvedTasksByOwner = new Map<string, string[]>()
  for (const task of allTasks) {
    if (task.status !== 'completed' && task.owner) {
      const existing = unresolvedTasksByOwner.get(task.owner) ?? []
      existing.push(task.id)
      unresolvedTasksByOwner.set(task.owner, existing)
    }
  }

  return teamData.members.map(member => {
    const tasksByName = unresolvedTasksByOwner.get(member.name) ?? []
    const tasksById = unresolvedTasksByOwner.get(member.agentId) ?? []
    const currentTasks = uniq([...tasksByName, ...tasksById])
    return {
      agentId: member.agentId,
      name: member.name,
      agentType: member.agentType,
      status: currentTasks.length === 0 ? 'idle' : 'busy',
      currentTasks,
    }
  })
}

export type UnassignTasksResult = {
  unassignedTasks: Array<{ id: string; subject: string }>
  notificationMessage: string
}

export async function unassignTeammateTasks(
  teamName: string,
  teammateId: string,
  teammateName: string,
  reason: 'terminated' | 'shutdown',
): Promise<UnassignTasksResult> {
  const tasks = await listTaskItems(teamName)
  const unresolvedAssignedTasks = tasks.filter(
    t =>
      t.status !== 'completed' &&
      (t.owner === teammateId || t.owner === teammateName),
  )

  for (const task of unresolvedAssignedTasks) {
    await updateTaskItem(
      teamName,
      task.id,
      { owner: null, status: 'pending' },
      { runHooks: false },
    )
  }

  const actionVerb =
    reason === 'terminated' ? 'was terminated' : 'has shut down'
  let notificationMessage = `${teammateName} ${actionVerb}.`
  if (unresolvedAssignedTasks.length > 0) {
    const taskList = unresolvedAssignedTasks
      .map(t => `#${t.id} "${t.subject}"`)
      .join(', ')
    notificationMessage += ` ${unresolvedAssignedTasks.length} task(s) were unassigned: ${taskList}. Use TaskList to check availability and TaskUpdate with owner to reassign them to idle teammates.`
  }

  return {
    unassignedTasks: unresolvedAssignedTasks.map(t => ({
      id: t.id,
      subject: t.subject,
    })),
    notificationMessage,
  }
}

export const DEFAULT_TASKS_MODE_TASK_LIST_ID = 'tasklist'
