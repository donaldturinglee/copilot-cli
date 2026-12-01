/**
 * Lockfile-protected persistence and in-memory session store management for
 * scheduled cron prompts (`.copilot/scheduled_tasks.json` + session tasks).
 */

import { randomUUID } from 'crypto'
import { existsSync, readFileSync } from 'fs'
import { mkdir, writeFile } from 'fs/promises'
import { join } from 'path'
import {
  addSessionCronTask,
  getProjectRoot,
  getSessionCronTasks,
  removeSessionCronTasks,
} from '../bootstrap/state.js'
import { parseCronExpression, validateCronExpression } from './cron.js'
import {
  type CronJitterConfig,
  DEFAULT_CRON_JITTER_CONFIG,
  isRecurringTaskAged,
  jitteredNextCronRunMs,
  nextCronRunMs,
  oneShotJitteredNextCronRunMs,
} from './cron_jitter_config.js'
import { withCronTasksFileLock } from './cron_tasks_lock.js'
import { logForDebugging } from './debug.js'
import { isFsInaccessible } from './errors.js'
import { getFsImplementation } from './fs_operations.js'
import { safeParseJson } from './json.js'
import { logError } from './log.js'
import { jsonStringify } from './slow_operations.js'

export {
  type CronJitterConfig,
  DEFAULT_CRON_JITTER_CONFIG,
  isRecurringTaskAged,
  jitteredNextCronRunMs,
  nextCronRunMs,
  oneShotJitteredNextCronRunMs,
}

export const MAX_CRON_TASKS = 50

export type CronTask = {
  id: string
  /** 5-field cron expression in local time. */
  cron: string
  /** Prompt enqueued when the task fires. */
  prompt: string
  /** Epoch ms when the task was created. */
  createdAt: number
  /** Epoch ms of the most recent recurring fire. */
  lastFiredAt?: number
  /** When true, reschedules on fire until cancelled or aged out. */
  recurring?: boolean
  /** When true, exempt from `recurringMaxAgeMs` auto-expiration. */
  permanent?: boolean
  /** Runtime-only: `false` marks in-memory session-only tasks. */
  durable?: boolean
  /** Optional opt-out from jitter so fires land on exact cron boundaries. */
  exact?: boolean
  /** Runtime-only teammate routing target. */
  agentId?: string
}

export type AddCronTaskOptions = {
  cron: string
  prompt: string
  recurring?: boolean
  durable?: boolean
  exact?: boolean
  permanent?: boolean
  createdAt?: number
  agentId?: string
  dir?: string
}

type CronFile = { tasks: CronTask[] }

type SessionTaskRuntimeMeta = {
  lastFiredAt?: number
  exact?: boolean
  permanent?: boolean
}

const sessionTaskMeta = new Map<string, SessionTaskRuntimeMeta>()

const CRON_DIR_REL = '.copilot'
const CRON_FILE_REL = join(CRON_DIR_REL, 'scheduled_tasks.json')

/**
 * Resolves the path to `<dir>/.copilot/scheduled_tasks.json` (defaulting `dir`
 * to `getProjectRoot()`).
 */
export function getCronFilePath(dir?: string): string {
  return join(dir ?? getProjectRoot(), CRON_FILE_REL)
}

function toPersistedCronTask(task: CronTask): CronTask {
  return {
    id: task.id,
    cron: task.cron,
    prompt: task.prompt,
    createdAt: task.createdAt,
    ...(typeof task.lastFiredAt === 'number'
      ? { lastFiredAt: task.lastFiredAt }
      : {}),
    ...(task.recurring ? { recurring: true } : {}),
    ...(task.permanent ? { permanent: true } : {}),
    ...(task.exact ? { exact: true } : {}),
  }
}

/**
 * Reads and validates `.copilot/scheduled_tasks.json`. Returns `[]` if missing,
 * empty, or malformed; skips individual malformed or invalid-cron entries.
 */
export async function readCronTasks(dir?: string): Promise<CronTask[]> {
  const fs = getFsImplementation()
  let raw: string
  try {
    raw = await fs.readFile(getCronFilePath(dir), { encoding: 'utf-8' })
  } catch (err: unknown) {
    if (isFsInaccessible(err)) return []
    logError(err)
    return []
  }

  const parsed = safeParseJson(raw, false)
  if (!parsed || typeof parsed !== 'object') return []
  const file = parsed as Partial<CronFile>
  if (!Array.isArray(file.tasks)) return []

  const out: CronTask[] = []
  for (const item of file.tasks) {
    if (
      !item ||
      typeof item.id !== 'string' ||
      typeof item.cron !== 'string' ||
      typeof item.prompt !== 'string' ||
      typeof item.createdAt !== 'number'
    ) {
      logForDebugging(
        `[ScheduledTasks] skipping malformed task: ${jsonStringify(item)}`,
      )
      continue
    }
    if (!parseCronExpression(item.cron)) {
      logForDebugging(
        `[ScheduledTasks] skipping task ${item.id} with invalid cron '${item.cron}'`,
      )
      continue
    }
    out.push({
      id: item.id,
      cron: item.cron,
      prompt: item.prompt,
      createdAt: item.createdAt,
      ...(typeof item.lastFiredAt === 'number'
        ? { lastFiredAt: item.lastFiredAt }
        : {}),
      ...(item.recurring ? { recurring: true } : {}),
      ...(item.permanent ? { permanent: true } : {}),
      ...(item.exact ? { exact: true } : {}),
    })
  }
  return out
}

/**
 * Synchronously checks whether `.copilot/scheduled_tasks.json` exists and has
 * at least one entry.
 */
export function hasCronTasksSync(dir?: string): boolean {
  let raw: string
  try {
    raw = readFileSync(getCronFilePath(dir), 'utf-8')
  } catch {
    return false
  }
  const parsed = safeParseJson(raw, false)
  if (!parsed || typeof parsed !== 'object') return false
  const tasks = (parsed as Partial<CronFile>).tasks
  return Array.isArray(tasks) && tasks.length > 0
}

/**
 * Writes `tasks` to `.copilot/scheduled_tasks.json`, creating `.copilot/` if needed.
 * Strips runtime-only `durable` flags before serialization.
 */
export async function writeCronTasks(
  tasks: readonly CronTask[],
  dir?: string,
): Promise<void> {
  const root = dir ?? getProjectRoot()
  await mkdir(join(root, CRON_DIR_REL), { recursive: true })
  const body: CronFile = {
    tasks: tasks.map(toPersistedCronTask),
  }
  await writeFile(
    getCronFilePath(root),
    jsonStringify(body, null, 2) + '\n',
    'utf-8',
  )
}

/**
 * Returns session-only cron tasks merged with any runtime metadata (`lastFiredAt`, `exact`).
 */
export function getEnrichedSessionCronTasks(): CronTask[] {
  const rawTasks = getSessionCronTasks()
  const activeIds = new Set(rawTasks.map(t => t.id))
  for (const key of sessionTaskMeta.keys()) {
    if (!activeIds.has(key)) {
      sessionTaskMeta.delete(key)
    }
  }
  return rawTasks.map(task => {
    const meta = sessionTaskMeta.get(task.id)
    return {
      ...task,
      ...(meta?.lastFiredAt !== undefined
        ? { lastFiredAt: meta.lastFiredAt }
        : {}),
      ...(meta?.exact ? { exact: true } : {}),
      ...(meta?.permanent ? { permanent: true } : {}),
      durable: false as const,
    }
  })
}

/**
 * Adds a scheduled cron task (either session-only in memory or durable in
 * `.copilot/scheduled_tasks.json` under a lockfile) and returns its 8-char ID.
 */
export async function addCronTask(options: AddCronTaskOptions): Promise<string>
export async function addCronTask(
  cron: string,
  prompt: string,
  recurring?: boolean,
  durable?: boolean,
  agentId?: string,
  dir?: string,
): Promise<string>
export async function addCronTask(
  cronOrOptions: string | AddCronTaskOptions,
  promptArg?: string,
  recurringArg = true,
  durableArg = false,
  agentIdArg?: string,
  dirArg?: string,
): Promise<string> {
  const opts: AddCronTaskOptions =
    typeof cronOrOptions === 'string'
      ? {
          cron: cronOrOptions,
          prompt: promptArg ?? '',
          recurring: recurringArg,
          durable: durableArg,
          agentId: agentIdArg,
          dir: dirArg,
        }
      : cronOrOptions

  const {
    cron,
    prompt,
    recurring = true,
    durable = false,
    exact,
    permanent,
    createdAt = Date.now(),
    agentId,
    dir,
  } = opts

  const validation = validateCronExpression(cron, new Date(createdAt))
  if (!validation.valid) {
    throw new Error(validation.error)
  }

  const id = randomUUID().slice(0, 8)
  const baseTask: CronTask = {
    id,
    cron: cron.trim(),
    prompt,
    createdAt,
    ...(recurring ? { recurring: true } : {}),
    ...(permanent ? { permanent: true } : {}),
    ...(exact ? { exact: true } : {}),
  }

  if (!durable) {
    const existingAll = await listCronTasks(dir)
    if (existingAll.length >= MAX_CRON_TASKS) {
      throw new Error(
        `Too many scheduled jobs (max ${MAX_CRON_TASKS}). Cancel one first.`,
      )
    }
    addSessionCronTask({
      id: baseTask.id,
      cron: baseTask.cron,
      prompt: baseTask.prompt,
      createdAt: baseTask.createdAt,
      ...(recurring ? { recurring: true } : {}),
      ...(agentId ? { agentId } : {}),
    })
    if (exact || permanent) {
      sessionTaskMeta.set(id, {
        ...(exact ? { exact: true } : {}),
        ...(permanent ? { permanent: true } : {}),
      })
    }
    return id
  }

  await withCronTasksFileLock(async () => {
    const fileTasks = await readCronTasks(dir)
    const sessionCount = getSessionCronTasks().length
    if (fileTasks.length + sessionCount >= MAX_CRON_TASKS) {
      throw new Error(
        `Too many scheduled jobs (max ${MAX_CRON_TASKS}). Cancel one first.`,
      )
    }
    fileTasks.push(baseTask)
    await writeCronTasks(fileTasks, dir)
  }, dir)

  return id
}

/**
 * Removes scheduled tasks by ID across both the in-memory session store and
 * `.copilot/scheduled_tasks.json`. Returns `true` if at least one task was removed.
 */
export async function removeCronTasks(
  ids: readonly string[],
  dir?: string,
): Promise<boolean> {
  if (ids.length === 0) return false
  for (const id of ids) {
    sessionTaskMeta.delete(id)
  }
  const removedFromSession = removeSessionCronTasks(ids)
  if (removedFromSession === ids.length && !existsSync(getCronFilePath(dir))) {
    return removedFromSession > 0
  }

  if (!existsSync(getCronFilePath(dir))) {
    return removedFromSession > 0
  }

  const idSet = new Set(ids)
  let removedFromFile = 0
  await withCronTasksFileLock(async () => {
    const tasks = await readCronTasks(dir)
    const remaining = tasks.filter(t => !idSet.has(t.id))
    removedFromFile = tasks.length - remaining.length
    if (removedFromFile > 0) {
      await writeCronTasks(remaining, dir)
    }
  }, dir)

  return removedFromSession + removedFromFile > 0
}

/**
 * Removes a single scheduled cron task by ID.
 */
export async function removeCronTask(
  id: string,
  dir?: string,
): Promise<boolean> {
  return removeCronTasks([id], dir)
}

/**
 * Stamps `lastFiredAt` on recurring tasks (batched under a single lockfile write
 * for durable tasks).
 */
export async function markCronTasksFired(
  ids: readonly string[],
  firedAt: number = Date.now(),
  dir?: string,
): Promise<void> {
  if (ids.length === 0) return

  const sessionIds = new Set(getSessionCronTasks().map(t => t.id))
  const fileCandidateIds: string[] = []
  for (const id of ids) {
    if (sessionIds.has(id)) {
      const prev = sessionTaskMeta.get(id)
      sessionTaskMeta.set(id, { ...prev, lastFiredAt: firedAt })
    } else {
      fileCandidateIds.push(id)
    }
  }

  if (fileCandidateIds.length === 0 || !existsSync(getCronFilePath(dir))) {
    return
  }

  const idSet = new Set(fileCandidateIds)
  await withCronTasksFileLock(async () => {
    const tasks = await readCronTasks(dir)
    let changed = false
    for (const task of tasks) {
      if (idSet.has(task.id)) {
        task.lastFiredAt = firedAt
        changed = true
      }
    }
    if (changed) {
      await writeCronTasks(tasks, dir)
    }
  }, dir)
}

/**
 * Stamps `lastFiredAt` on a single scheduled task.
 */
export async function markCronTaskFired(
  id: string,
  firedAt: number = Date.now(),
  dir?: string,
): Promise<void> {
  await markCronTasksFired([id], firedAt, dir)
}

/**
 * Lists durable tasks from `.copilot/scheduled_tasks.json` merged with active
 * in-memory session tasks (`durable: false`).
 */
export async function listCronTasks(
  dir?: string,
  options?: { includeSession?: boolean },
): Promise<CronTask[]> {
  const fileTasks = await readCronTasks(dir)
  const includeSession = options?.includeSession ?? true
  if (!includeSession) {
    return fileTasks
  }
  const sessionTasks = getEnrichedSessionCronTasks()
  return [...fileTasks, ...sessionTasks]
}

export const listAllCronTasks = listCronTasks

/**
 * Returns tasks whose initial scheduled run (anchored from `createdAt`) is in the past.
 */
export function findMissedTasks(
  tasks: readonly CronTask[],
  nowMs: number,
): CronTask[] {
  return tasks.filter(task => {
    const next = nextCronRunMs(task.cron, task.createdAt)
    return next !== null && next < nowMs
  })
}
