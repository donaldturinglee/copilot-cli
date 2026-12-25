/**
 * Non-React in-session CronScheduler for `.copilot/scheduled_tasks.json` and
 * in-memory session cron tasks.
 *
 * Features:
 * - Unref'd timers (`setInterval` + precision `setTimeout`) so idle Node/Bun
 *   processes are never prevented from exiting.
 * - Enqueues due prompts into the module command queue with
 *   `{ value: prompt, mode: 'prompt', priority: 'later', workload: 'cron' }`
 *   only when the session is idle (unless `assistantMode` is enabled).
 * - One-shot auto-deletion on fire, recurring forward rescheduling from `now`
 *   (preventing rapid catch-up storms), and `recurringMaxAgeMs` auto-expiry.
 * - Missed one-shot catch-up surfacing on initial durable load.
 * - Deterministic `tickNowForTesting(nowMs)` for unit testing.
 */

import type { FSWatcher } from 'chokidar'
import {
  getScheduledTasksEnabled,
  setScheduledTasksEnabled,
} from '../bootstrap/state.js'
import { logEvent } from '../services/analytics/index.js'
import { cronToHuman } from './cron.js'
import {
  type CronJitterConfig,
  DEFAULT_CRON_JITTER_CONFIG,
  isRecurringTaskAged,
  jitteredNextCronRunMs,
  oneShotJitteredNextCronRunMs,
} from './cron_jitter_config.js'
import {
  type CronTask,
  findMissedTasks,
  getCronFilePath,
  getEnrichedSessionCronTasks,
  hasCronTasksSync,
  markCronTasksFired,
  readCronTasks,
  removeCronTasks,
} from './cron_tasks.js'
import {
  releaseSchedulerLock,
  type SchedulerLockOptions,
  tryAcquireSchedulerLock,
} from './cron_tasks_lock.js'
import { logForDebugging } from './debug.js'
import { enqueue } from './message_queue_manager.js'
import { WORKLOAD_CRON } from './workload_context.js'

const DEFAULT_CHECK_INTERVAL_MS = 1000
const FILE_STABILITY_MS = 300
const LOCK_PROBE_INTERVAL_MS = 5000

export type MissedTaskPolicy = 'notify' | 'fire' | 'skip'

export type CronSchedulerOptions = {
  /** Called when a task prompt or missed-task notification fires. Defaults to `enqueue` with `workload: 'cron'`. */
  onFire?: (prompt: string) => void
  /** Receives the full `CronTask` on normal fires (when set, overrides `onFire` for task fires). */
  onFireTask?: (task: CronTask) => void
  /** Receives missed one-shot durable tasks on initial load (overrides `missedTaskPolicy`). */
  onMissed?: (tasks: CronTask[]) => void
  /** Policy for missed durable one-shot tasks discovered on initial load. Defaults to `'notify'`. */
  missedTaskPolicy?: MissedTaskPolicy
  /** While true, firing is deferred until the next idle tick (unless `assistantMode` is true). */
  isLoading?: () => boolean
  /** Bypasses the `isLoading` gate and auto-enables on `start()`. */
  assistantMode?: boolean
  /** Project root override containing `.copilot/scheduled_tasks.json`. */
  dir?: string
  /** Stable lock owner identity (defaults to `getSessionId()`). */
  lockIdentity?: string
  /** Whether to evaluate in-memory session tasks alongside durable tasks. Defaults to `true`. */
  includeSessionTasks?: boolean
  /** Per-tick jitter/expiry configuration provider. */
  getJitterConfig?: () => CronJitterConfig
  /** Killswitch polled every tick; when true, halts firing immediately. */
  isKilled?: () => boolean
  /** Optional per-task predicate gate. */
  filter?: (task: CronTask) => boolean
  /** Polling interval in ms (default `1000`). */
  checkIntervalMs?: number
}

function defaultEnqueueCronPrompt(prompt: string): void {
  enqueue({
    value: prompt,
    mode: 'prompt',
    priority: 'later',
    isMeta: true,
    workload: WORKLOAD_CRON,
  })
}

export class CronScheduler {
  private readonly onFire: (prompt: string) => void
  private readonly onFireTask?: (task: CronTask) => void
  private readonly onMissed?: (tasks: CronTask[]) => void
  private readonly missedTaskPolicy: MissedTaskPolicy
  private readonly isLoading: () => boolean
  private readonly assistantMode: boolean
  private readonly dir?: string
  private readonly lockOpts?: SchedulerLockOptions
  private readonly includeSessionTasks: boolean
  private readonly getJitterConfig?: () => CronJitterConfig
  private readonly isKilled?: () => boolean
  private readonly filter?: (task: CronTask) => boolean
  private readonly checkIntervalMs: number

  private durableTasks: CronTask[] = []
  private readonly nextFireAt = new Map<string, number>()
  private readonly missedHandled = new Set<string>()
  private readonly inFlight = new Set<string>()

  private enablePoll: ReturnType<typeof setInterval> | null = null
  private checkTimer: ReturnType<typeof setInterval> | null = null
  private wakeTimer: ReturnType<typeof setTimeout> | null = null
  private lockProbeTimer: ReturnType<typeof setInterval> | null = null
  private watcher: FSWatcher | null = null

  private stopped = true
  private enabled = false
  private initialLoadDone = false
  private isOwner = false

  constructor(options: CronSchedulerOptions = {}) {
    this.onFire = options.onFire ?? defaultEnqueueCronPrompt
    this.onFireTask = options.onFireTask
    this.onMissed = options.onMissed
    this.missedTaskPolicy = options.missedTaskPolicy ?? 'notify'
    this.isLoading = options.isLoading ?? (() => false)
    this.assistantMode = options.assistantMode ?? false
    this.dir = options.dir
    this.lockOpts =
      options.dir !== undefined || options.lockIdentity !== undefined
        ? { dir: options.dir, lockIdentity: options.lockIdentity }
        : undefined
    this.includeSessionTasks = options.includeSessionTasks ?? true
    this.getJitterConfig = options.getJitterConfig
    this.isKilled = options.isKilled
    this.filter = options.filter
    this.checkIntervalMs = options.checkIntervalMs ?? DEFAULT_CHECK_INTERVAL_MS
  }

  /**
   * Starts the scheduler, acquiring the lease lock and arming unref'd timers.
   */
  start(): void {
    if (!this.stopped) return
    this.stopped = false

    if (this.dir !== undefined) {
      logForDebugging(
        `[ScheduledTasks] scheduler start() — dir=${this.dir}, hasTasks=${hasCronTasksSync(this.dir)}`,
      )
      void this.enable()
      return
    }

    if (
      !getScheduledTasksEnabled() &&
      (this.assistantMode ||
        hasCronTasksSync() ||
        getEnrichedSessionCronTasks().length > 0)
    ) {
      setScheduledTasksEnabled(true)
    }

    if (getScheduledTasksEnabled()) {
      void this.enable()
      return
    }

    this.enablePoll = setInterval(() => {
      if (
        getScheduledTasksEnabled() ||
        getEnrichedSessionCronTasks().length > 0
      ) {
        setScheduledTasksEnabled(true)
        void this.enable()
      }
    }, this.checkIntervalMs)
    this.enablePoll.unref?.()
  }

  /**
   * Stops all timers, closes file watchers, and releases the scheduler lease lock.
   */
  stop(): void {
    this.stopped = true
    this.enabled = false
    if (this.enablePoll) {
      clearInterval(this.enablePoll)
      this.enablePoll = null
    }
    if (this.checkTimer) {
      clearInterval(this.checkTimer)
      this.checkTimer = null
    }
    if (this.wakeTimer) {
      clearTimeout(this.wakeTimer)
      this.wakeTimer = null
    }
    if (this.lockProbeTimer) {
      clearInterval(this.lockProbeTimer)
      this.lockProbeTimer = null
    }
    if (this.watcher) {
      void this.watcher.close()
      this.watcher = null
    }
    if (this.isOwner) {
      this.isOwner = false
      void releaseSchedulerLock(this.lockOpts)
    }
  }

  /**
   * Returns true while `start()` is active and `stop()` has not been called.
   */
  isRunning(): boolean {
    return !this.stopped
  }

  /**
   * Returns the epoch ms of the soonest scheduled fire across loaded tasks,
   * or `null` when no pending fires exist.
   */
  getNextFireTime(): number | null {
    let min = Infinity
    for (const fireTime of this.nextFireAt.values()) {
      if (fireTime < min) min = fireTime
    }
    return min === Infinity ? null : min
  }

  /**
   * Deterministically executes one scheduler load + evaluation cycle at `nowMs`
   * and awaits any resulting persistence mutations (one-shot cleanup or
   * `lastFiredAt` updates).
   */
  async tickNowForTesting(nowMs: number = Date.now()): Promise<void> {
    if (!this.isOwner) {
      this.isOwner = await tryAcquireSchedulerLock(this.lockOpts).catch(
        () => false,
      )
    }
    const isInitial = !this.initialLoadDone
    this.initialLoadDone = true
    await this.loadDurableTasks(isInitial, nowMs, true)
    await this.runTick(nowMs, true)
  }

  private armWakeTimer(nowMs: number): void {
    if (this.stopped || !this.enabled) return
    if (this.wakeTimer) {
      clearTimeout(this.wakeTimer)
      this.wakeTimer = null
    }
    const soonest = this.getNextFireTime()
    if (soonest === null) return
    const delayMs = Math.max(0, soonest - nowMs)
    if (delayMs < this.checkIntervalMs) {
      this.wakeTimer = setTimeout(() => {
        this.wakeTimer = null
        if (!this.stopped) {
          void this.runTick(Date.now(), false)
        }
      }, delayMs)
      this.wakeTimer.unref?.()
    }
  }

  private async loadDurableTasks(
    initial: boolean,
    nowMs: number,
    awaitMutations: boolean,
  ): Promise<void> {
    const loaded = await readCronTasks(this.dir)
    if (this.stopped && !awaitMutations) return
    this.durableTasks = loaded

    if (!initial || !this.isOwner) return

    const missed = findMissedTasks(loaded, nowMs).filter(
      task =>
        !task.recurring &&
        !this.missedHandled.has(task.id) &&
        (!this.filter || this.filter(task)),
    )
    if (missed.length === 0) return

    for (const task of missed) {
      this.missedHandled.add(task.id)
      this.nextFireAt.set(task.id, Infinity)
    }

    logEvent('copilot_scheduled_task_missed', {
      count: missed.length,
    })

    if (this.onMissed) {
      this.onMissed(missed)
    } else if (this.missedTaskPolicy === 'fire') {
      for (const task of missed) {
        if (this.onFireTask) {
          this.onFireTask(task)
        } else {
          this.onFire(task.prompt)
        }
      }
    } else if (this.missedTaskPolicy === 'notify') {
      this.onFire(buildMissedTaskNotification(missed))
    }

    const missedIds = missed.map(t => t.id)
    const missedIdSet = new Set(missedIds)
    this.durableTasks = this.durableTasks.filter(t => !missedIdSet.has(t.id))
    for (const id of missedIds) {
      this.nextFireAt.delete(id)
    }

    const removalPromise = removeCronTasks(missedIds, this.dir).catch(err => {
      logForDebugging(
        `[ScheduledTasks] failed to remove missed tasks: ${String(err)}`,
      )
      return false
    })
    if (awaitMutations) {
      await removalPromise
    }
  }

  private async runTick(nowMs: number, awaitMutations: boolean): Promise<void> {
    if (this.isKilled?.()) return
    if (this.isLoading() && !this.assistantMode) return

    const seen = new Set<string>()
    const firedFileRecurring: string[] = []
    const removedFileIds: string[] = []
    const jitterCfg = this.getJitterConfig?.() ?? DEFAULT_CRON_JITTER_CONFIG

    const processTask = (task: CronTask, isSession: boolean): void => {
      if (this.filter && !this.filter(task)) return
      seen.add(task.id)
      if (this.inFlight.has(task.id)) return

      let next = this.nextFireAt.get(task.id)
      if (next === undefined) {
        next = task.recurring
          ? (jitteredNextCronRunMs(
              task.cron,
              task.lastFiredAt ?? task.createdAt,
              task.id,
              jitterCfg,
              { exact: task.exact, durable: !isSession },
            ) ?? Infinity)
          : (oneShotJitteredNextCronRunMs(
              task.cron,
              task.createdAt,
              task.id,
              jitterCfg,
              { exact: task.exact, durable: !isSession },
            ) ?? Infinity)
        this.nextFireAt.set(task.id, next)
        logForDebugging(
          `[ScheduledTasks] scheduled ${task.id} for ${next === Infinity ? 'never' : new Date(next).toISOString()}`,
        )
      }

      if (nowMs < next) return

      logForDebugging(
        `[ScheduledTasks] firing ${task.id}${task.recurring ? ' (recurring)' : ''}`,
      )
      logEvent('copilot_scheduled_task_fire', {
        recurring: Boolean(task.recurring),
        durable: !isSession,
      })

      if (this.onFireTask) {
        this.onFireTask(task)
      } else {
        this.onFire(task.prompt)
      }

      const aged = isRecurringTaskAged(
        task,
        nowMs,
        jitterCfg.recurringMaxAgeMs,
      )
      if (aged) {
        const ageHours = Math.floor((nowMs - task.createdAt) / 1000 / 60 / 60)
        logForDebugging(
          `[ScheduledTasks] recurring task ${task.id} aged out (${ageHours}h since creation), deleting after final fire`,
        )
        logEvent('copilot_scheduled_task_expired', {
          ageHours,
        })
      }

      if (task.recurring && !aged) {
        const newNext =
          jitteredNextCronRunMs(task.cron, nowMs, task.id, jitterCfg, {
            exact: task.exact,
            durable: !isSession,
          }) ?? Infinity
        this.nextFireAt.set(task.id, newNext)
        task.lastFiredAt = nowMs
        if (!isSession) {
          firedFileRecurring.push(task.id)
        }
      } else if (isSession) {
        void removeCronTasks([task.id])
        this.nextFireAt.delete(task.id)
        seen.delete(task.id)
      } else {
        removedFileIds.push(task.id)
        this.nextFireAt.delete(task.id)
        seen.delete(task.id)
      }
    }

    if (this.isOwner) {
      const snapshot = [...this.durableTasks]
      for (const task of snapshot) {
        processTask(task, false)
      }
    }

    if (this.includeSessionTasks) {
      for (const sessionTask of getEnrichedSessionCronTasks()) {
        processTask(sessionTask, true)
      }
    }

    const mutationPromises: Promise<unknown>[] = []

    if (removedFileIds.length > 0) {
      const removedSet = new Set(removedFileIds)
      this.durableTasks = this.durableTasks.filter(t => !removedSet.has(t.id))
      for (const id of removedFileIds) {
        this.inFlight.add(id)
      }
      const p = removeCronTasks(removedFileIds, this.dir)
        .catch(err =>
          logForDebugging(
            `[ScheduledTasks] failed to remove tasks: ${String(err)}`,
          ),
        )
        .finally(() => {
          for (const id of removedFileIds) {
            this.inFlight.delete(id)
          }
        })
      mutationPromises.push(p)
    }

    if (firedFileRecurring.length > 0) {
      for (const id of firedFileRecurring) {
        this.inFlight.add(id)
      }
      const p = markCronTasksFired(firedFileRecurring, nowMs, this.dir)
        .catch(err =>
          logForDebugging(
            `[ScheduledTasks] failed to persist lastFiredAt: ${String(err)}`,
          ),
        )
        .finally(() => {
          for (const id of firedFileRecurring) {
            this.inFlight.delete(id)
          }
        })
      mutationPromises.push(p)
    }

    if (seen.size === 0) {
      this.nextFireAt.clear()
    } else {
      for (const id of this.nextFireAt.keys()) {
        if (!seen.has(id)) {
          this.nextFireAt.delete(id)
        }
      }
    }

    if (awaitMutations && mutationPromises.length > 0) {
      await Promise.all(mutationPromises)
    }

    this.armWakeTimer(nowMs)
  }

  private async enable(): Promise<void> {
    if (this.stopped || this.enabled) return
    this.enabled = true

    if (this.enablePoll) {
      clearInterval(this.enablePoll)
      this.enablePoll = null
    }

    this.isOwner = await tryAcquireSchedulerLock(this.lockOpts).catch(
      () => false,
    )
    if (this.stopped) {
      if (this.isOwner) {
        this.isOwner = false
        void releaseSchedulerLock(this.lockOpts)
      }
      return
    }

    if (!this.isOwner) {
      this.lockProbeTimer = setInterval(() => {
        void tryAcquireSchedulerLock(this.lockOpts)
          .then(owned => {
            if (this.stopped) {
              if (owned) void releaseSchedulerLock(this.lockOpts)
              return
            }
            if (owned) {
              this.isOwner = true
              if (this.lockProbeTimer) {
                clearInterval(this.lockProbeTimer)
                this.lockProbeTimer = null
              }
              void this.loadDurableTasks(!this.initialLoadDone, Date.now(), false)
              this.initialLoadDone = true
            }
          })
          .catch(err => logForDebugging(String(err), { level: 'error' }))
      }, LOCK_PROBE_INTERVAL_MS)
      this.lockProbeTimer.unref?.()
    }

    const isInitial = !this.initialLoadDone
    this.initialLoadDone = true
    await this.loadDurableTasks(isInitial, Date.now(), false)
    if (this.stopped) return

    try {
      const chokidarModule = await import('chokidar')
      if (this.stopped) return
      const cronPath = getCronFilePath(this.dir)
      this.watcher = chokidarModule.default.watch(cronPath, {
        persistent: false,
        ignoreInitial: true,
        awaitWriteFinish: { stabilityThreshold: FILE_STABILITY_MS },
        ignorePermissionErrors: true,
      })
      this.watcher.on('add', () => {
        void this.loadDurableTasks(false, Date.now(), false)
      })
      this.watcher.on('change', () => {
        void this.loadDurableTasks(false, Date.now(), false)
      })
      this.watcher.on('unlink', () => {
        if (!this.stopped) {
          this.durableTasks = []
          for (const id of Array.from(this.nextFireAt.keys())) {
            const sessionHas = getEnrichedSessionCronTasks().some(
              s => s.id === id,
            )
            if (!sessionHas) {
              this.nextFireAt.delete(id)
            }
          }
        }
      })
    } catch (err: unknown) {
      logForDebugging(
        `[ScheduledTasks] chokidar watcher unavailable: ${String(err)}`,
      )
    }

    this.checkTimer = setInterval(() => {
      void this.runTick(Date.now(), false)
    }, this.checkIntervalMs)
    this.checkTimer.unref?.()

    void this.runTick(Date.now(), false)
  }
}

/**
 * Factory wrapper constructing a `CronScheduler` instance.
 */
export function createCronScheduler(
  options: CronSchedulerOptions = {},
): CronScheduler {
  return new CronScheduler(options)
}

/**
 * Formats a prompt-injection-safe notification for missed one-shot durable tasks
 * so the assistant asks user confirmation before executing overdue prompts.
 */
export function buildMissedTaskNotification(
  missed: readonly CronTask[],
): string {
  const plural = missed.length > 1
  const header =
    `The following one-shot scheduled task${plural ? 's were' : ' was'} missed while Copilot CLI was not running. ` +
    `${plural ? 'They have' : 'It has'} already been removed from .copilot/scheduled_tasks.json.\n\n` +
    `Do NOT execute ${plural ? 'these prompts' : 'this prompt'} yet. ` +
    `First use the AskUserQuestion tool to ask whether to run ${plural ? 'each one' : 'it'} now. ` +
    `Only execute if the user confirms.`

  const blocks = missed.map(task => {
    const meta = `[${cronToHuman(task.cron)}, created ${new Date(task.createdAt).toLocaleString()}]`
    const longestRun = (task.prompt.match(/`+/g) ?? []).reduce(
      (max, run) => Math.max(max, run.length),
      0,
    )
    const fence = '`'.repeat(Math.max(3, longestRun + 1))
    return `${meta}\n${fence}\n${task.prompt}\n${fence}`
  })

  return `${header}\n\n${blocks.join('\n\n')}`
}
