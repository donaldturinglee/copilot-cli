/**
 * Cross-process lockfile helpers for `.copilot/scheduled_tasks.json`:
 * 1. Per-project scheduler lease lock (`.copilot/scheduled_tasks.lock`) so only
 *    one active session drives durable task execution at a time, with PID
 *    liveness checks and automatic stale-lock takeover.
 * 2. Read-modify-write mutex (`withCronTasksFileLock`) backed by `lockfile.ts`
 *    plus an in-process async queue so concurrent task mutations never clobber.
 */

import { mkdir, readFile, unlink, writeFile } from 'fs/promises'
import { dirname, join } from 'path'
import { z } from 'zod/v4'
import { getProjectRoot, getSessionId } from '../bootstrap/state.js'
import { registerCleanup } from './cleanup_registry.js'
import { logForDebugging } from './debug.js'
import { getErrnoCode } from './errors.js'
import { isProcessRunning } from './generic_process_utils.js'
import { safeParseJson } from './json.js'
import { lazySchema } from './lazy_schema.js'
import * as lockfile from './lockfile.js'
import { jsonStringify } from './slow_operations.js'

const CRON_DIR_REL = '.copilot'
const LOCK_FILE_REL = join(CRON_DIR_REL, 'scheduled_tasks.lock')
const WRITE_LOCK_FILE_NAME = 'scheduled_tasks.write.lock'

const schedulerLockSchema = lazySchema(() =>
  z.object({
    sessionId: z.string(),
    pid: z.number(),
    acquiredAt: z.number(),
  }),
)

export type SchedulerLock = z.infer<ReturnType<typeof schedulerLockSchema>>

export type SchedulerLockOptions = {
  dir?: string
  lockIdentity?: string
}

let unregisterCleanup: (() => void) | undefined
let lastBlockedBy: string | undefined

const inProcessWriteChains = new Map<string, Promise<void>>()

export function getSchedulerLockPath(dir?: string): string {
  return join(dir ?? getProjectRoot(), LOCK_FILE_REL)
}

async function readSchedulerLock(
  dir?: string,
): Promise<SchedulerLock | undefined> {
  let raw: string
  try {
    raw = await readFile(getSchedulerLockPath(dir), 'utf8')
  } catch {
    return undefined
  }
  const result = schedulerLockSchema().safeParse(safeParseJson(raw, false))
  return result.success ? result.data : undefined
}

async function tryCreateExclusive(
  lockData: SchedulerLock,
  dir?: string,
): Promise<boolean> {
  const path = getSchedulerLockPath(dir)
  const body = jsonStringify(lockData)
  try {
    await writeFile(path, body, { flag: 'wx' })
    return true
  } catch (err: unknown) {
    const code = getErrnoCode(err)
    if (code === 'EEXIST') return false
    if (code === 'ENOENT') {
      await mkdir(dirname(path), { recursive: true })
      try {
        await writeFile(path, body, { flag: 'wx' })
        return true
      } catch (retryErr: unknown) {
        if (getErrnoCode(retryErr) === 'EEXIST') return false
        throw retryErr
      }
    }
    throw err
  }
}

function registerLockCleanup(opts?: SchedulerLockOptions): void {
  unregisterCleanup?.()
  unregisterCleanup = registerCleanup(async () => {
    await releaseSchedulerLock(opts)
  })
}

/**
 * Attempts to acquire the per-project scheduler lease lock.
 * Returns `true` if acquired (or already owned by `lockIdentity`/session),
 * `false` if another live process currently holds the lock.
 */
export async function tryAcquireSchedulerLock(
  opts?: SchedulerLockOptions,
): Promise<boolean> {
  const dir = opts?.dir
  const sessionId = opts?.lockIdentity ?? getSessionId()
  const lockData: SchedulerLock = {
    sessionId,
    pid: process.pid,
    acquiredAt: Date.now(),
  }

  if (await tryCreateExclusive(lockData, dir)) {
    lastBlockedBy = undefined
    registerLockCleanup(opts)
    logForDebugging(
      `[ScheduledTasks] acquired scheduler lock (PID ${process.pid})`,
    )
    return true
  }

  const existing = await readSchedulerLock(dir)

  if (existing?.sessionId === sessionId) {
    if (existing.pid !== process.pid) {
      await writeFile(getSchedulerLockPath(dir), jsonStringify(lockData))
      registerLockCleanup(opts)
    }
    return true
  }

  if (existing && isProcessRunning(existing.pid)) {
    if (lastBlockedBy !== existing.sessionId) {
      lastBlockedBy = existing.sessionId
      logForDebugging(
        `[ScheduledTasks] scheduler lock held by session ${existing.sessionId} (PID ${existing.pid})`,
      )
    }
    return false
  }

  if (existing) {
    logForDebugging(
      `[ScheduledTasks] recovering stale scheduler lock from PID ${existing.pid}`,
    )
  }
  await unlink(getSchedulerLockPath(dir)).catch(() => {})
  if (await tryCreateExclusive(lockData, dir)) {
    lastBlockedBy = undefined
    registerLockCleanup(opts)
    return true
  }
  return false
}

/**
 * Releases the scheduler lease lock if owned by the current session/identity.
 */
export async function releaseSchedulerLock(
  opts?: SchedulerLockOptions,
): Promise<void> {
  unregisterCleanup?.()
  unregisterCleanup = undefined
  lastBlockedBy = undefined

  const dir = opts?.dir
  const sessionId = opts?.lockIdentity ?? getSessionId()
  const existing = await readSchedulerLock(dir)
  if (!existing || existing.sessionId !== sessionId) return
  try {
    await unlink(getSchedulerLockPath(dir))
    logForDebugging('[ScheduledTasks] released scheduler lock')
  } catch {
    // Already removed
  }
}

/**
 * Serializes read-modify-write operations on `.copilot/scheduled_tasks.json`
 * across both in-process async callers and concurrent OS processes via `lockfile`.
 */
export async function withCronTasksFileLock<Result>(
  fn: () => Promise<Result>,
  dir?: string,
): Promise<Result> {
  const root = (dir ?? getProjectRoot()).normalize('NFC')
  const cronDir = join(root, CRON_DIR_REL)

  const prev = inProcessWriteChains.get(cronDir) ?? Promise.resolve()
  let releaseInProcess!: () => void
  const gate = new Promise<void>(resolve => {
    releaseInProcess = resolve
  })
  const chained = prev.then(() => gate)
  inProcessWriteChains.set(cronDir, chained)

  await prev
  try {
    await mkdir(cronDir, { recursive: true })
    let releaseFileLock: (() => Promise<void>) | undefined
    try {
      releaseFileLock = await lockfile.lock(cronDir, {
        lockfilePath: join(cronDir, WRITE_LOCK_FILE_NAME),
        stale: 10_000,
        retries: {
          retries: 5,
          minTimeout: 15,
          maxTimeout: 100,
        },
        onCompromised: err => {
          logForDebugging(
            `[ScheduledTasks] file write lock compromised: ${String(err)}`,
            { level: 'error' },
          )
        },
      })
    } catch (err: unknown) {
      logForDebugging(
        `[ScheduledTasks] proceeding after lockfile warning: ${String(err)}`,
      )
    }

    try {
      return await fn()
    } finally {
      if (releaseFileLock) {
        await releaseFileLock().catch(() => {})
      }
    }
  } finally {
    releaseInProcess()
    if (inProcessWriteChains.get(cronDir) === chained) {
      inProcessWriteChains.delete(cronDir)
    }
  }
}
