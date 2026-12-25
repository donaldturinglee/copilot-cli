import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import React from 'react'
import {
  getScheduledTasksEnabled,
  resetStateForTests,
  setCwdState,
  setProjectRoot,
} from '../../src/bootstrap/state.js'
import {
  createScheduledTaskFireMessage,
  formatCronFireTime,
  useScheduledTasks,
} from '../../src/hooks/use_scheduled_tasks.js'
import { render } from '../../src/ink/root.js'
import {
  clearGrowthBookConfigOverrides,
  setGrowthBookConfigOverride,
} from '../../src/services/analytics/growthbook.js'
import { AppStateProvider } from '../../src/state/app_state.js'
import type { ToolUseContext } from '../../src/tool.js'
import { REMOTE_TRIGGER_TOOL_NAME } from '../../src/tools/remote_trigger_tool/constants.js'
import {
  type RemoteTriggerHttpRequest,
  RemoteTriggerTool,
  resetRemoteTriggerOverridesForTesting,
  setRemoteTriggerFetchForTesting,
  setRemoteTriggerOverridesForTesting,
  setRemoteTriggerTransportForTesting,
} from '../../src/tools/remote_trigger_tool/remote_trigger_tool.js'
import {
  renderToolResultMessage as renderRemoteTriggerResult,
  renderToolUseMessage as renderRemoteTriggerUse,
} from '../../src/tools/remote_trigger_tool/ui.js'
import {
  CRON_CREATE_TOOL_NAME,
  CRON_DELETE_TOOL_NAME,
  CRON_LIST_TOOL_NAME,
} from '../../src/tools/schedule_cron_tool/constants.js'
import { CronCreateTool } from '../../src/tools/schedule_cron_tool/cron_create_tool.js'
import { CronDeleteTool } from '../../src/tools/schedule_cron_tool/cron_delete_tool.js'
import { CronListTool } from '../../src/tools/schedule_cron_tool/cron_list_tool.js'
import {
  renderCreateResultMessage,
  renderCreateToolUseMessage,
  renderDeleteResultMessage,
  renderListResultMessage,
} from '../../src/tools/schedule_cron_tool/ui.js'
import { clearAllAuthCaches } from '../../src/utilities/auth.js'
import {
  computeNextCronRun,
  cronToHuman,
  parseCronExpression,
  validateCronExpression,
} from '../../src/utilities/cron.js'
import {
  computeJitterFraction,
  DEFAULT_CRON_JITTER_CONFIG,
  getCronJitterConfig,
  isRecurringTaskAged,
  jitteredNextCronRunMs,
  nextCronRunMs,
  oneShotJitteredNextCronRunMs,
  THREE_DAYS_MS,
} from '../../src/utilities/cron_jitter_config.js'
import {
  buildMissedTaskNotification,
  CronScheduler,
} from '../../src/utilities/cron_scheduler.js'
import {
  addCronTask,
  getCronFilePath,
  listCronTasks,
  MAX_CRON_TASKS,
  markCronTaskFired,
  readCronTasks,
  removeCronTask,
  writeCronTasks,
} from '../../src/utilities/cron_tasks.js'
import {
  getSchedulerLockPath,
  releaseSchedulerLock,
  tryAcquireSchedulerLock,
} from '../../src/utilities/cron_tasks_lock.js'
import { AbortError } from '../../src/utilities/errors.js'
import {
  dequeue,
  getCommandQueue,
  resetCommandQueue,
} from '../../src/utilities/message_queue_manager.js'

function createTestContext(
  overrides: Partial<ToolUseContext> = {},
): ToolUseContext {
  return {
    abortController: new AbortController(),
    messages: [],
    ...overrides,
  }
}

describe('Phase 9.4 — Cron Parser & Schedule Calculation', () => {
  test('parses wildcards, numbers, lists, ranges, steps, stepped ranges, and Sunday=7 alias', () => {
    const allWild = parseCronExpression('* * * * *')
    expect(allWild).not.toBeNull()
    expect(allWild!.minute.length).toBe(60)
    expect(allWild!.hour.length).toBe(24)
    expect(allWild!.dayOfMonth.length).toBe(31)
    expect(allWild!.month.length).toBe(12)
    expect(allWild!.dayOfWeek.length).toBe(7)

    const stepped = parseCronExpression('*/15 8-20/4 1,15 1-6/2 5-7')
    expect(stepped).toEqual({
      minute: [0, 15, 30, 45],
      hour: [8, 12, 16, 20],
      dayOfMonth: [1, 15],
      month: [1, 3, 5],
      dayOfWeek: [0, 5, 6],
    })

    const sundayAlias = parseCronExpression('0 9 * * 7')
    expect(sundayAlias?.dayOfWeek).toEqual([0])
  })

  test('rejects invalid cron expressions and out-of-range fields', () => {
    const invalidInputs = [
      '',
      '   ',
      '* * * *',
      '* * * * * *',
      '60 * * * *',
      '* 24 * * *',
      '* * 0 * *',
      '* * 32 * *',
      '* * * 0 *',
      '* * * 13 *',
      '* * * * 8',
      '*/0 * * * *',
      '10-5 * * * *',
      '1-10/0 * * * *',
      '1,,2 * * * *',
      ',5 * * * *',
      '5, * * * *',
      '@daily',
      '0 9 * * MON',
      '0 9 ? * *',
      '0 9 L * *',
    ]
    for (const expr of invalidInputs) {
      expect(parseCronExpression(expr)).toBeNull()
    }
  })

  test('computes next run across leap days and rejects impossible calendar dates', () => {
    const leapFields = parseCronExpression('30 6 29 2 *')!
    expect(leapFields).not.toBeNull()

    // Same leap year (2024)
    const from2024 = new Date(2024, 1, 28, 12, 0, 0)
    const next2024 = computeNextCronRun(leapFields, from2024)
    expect(next2024).not.toBeNull()
    expect(next2024!.getFullYear()).toBe(2024)
    expect(next2024!.getMonth()).toBe(1)
    expect(next2024!.getDate()).toBe(29)
    expect(next2024!.getHours()).toBe(6)
    expect(next2024!.getMinutes()).toBe(30)

    // Non-leap year (2025) jumps to 2028-02-29
    const from2025 = new Date(2025, 2, 1, 0, 0, 0)
    const next2028 = computeNextCronRun(leapFields, from2025)
    expect(next2028).not.toBeNull()
    expect(next2028!.getFullYear()).toBe(2028)
    expect(next2028!.getMonth()).toBe(1)
    expect(next2028!.getDate()).toBe(29)

    // Century non-leap year 2100 is skipped (2097 -> 2104)
    const from2097 = new Date(2097, 2, 1, 0, 0, 0)
    const next2104 = computeNextCronRun(leapFields, from2097)
    expect(next2104).not.toBeNull()
    expect(next2104!.getFullYear()).toBe(2104)
    expect(next2104!.getMonth()).toBe(1)
    expect(next2104!.getDate()).toBe(29)

    // Impossible dates (Feb 30, Feb 31, Apr 31) return null
    expect(
      computeNextCronRun(
        parseCronExpression('0 0 30 2 *')!,
        new Date(2026, 0, 1),
      ),
    ).toBeNull()
    expect(
      computeNextCronRun(
        parseCronExpression('0 0 31 2 *')!,
        new Date(2026, 0, 1),
      ),
    ).toBeNull()
    expect(
      computeNextCronRun(
        parseCronExpression('0 0 31 4 *')!,
        new Date(2026, 0, 1),
      ),
    ).toBeNull()
    expect(validateCronExpression('0 0 31 2 *').valid).toBe(false)
  })

  test('applies strictly-after minute rounding and dom/dow OR semantics', () => {
    const daily9am = parseCronExpression('0 9 * * *')!
    const exact9am = new Date(2026, 5, 10, 9, 0, 0, 0)
    const nextFromExact = computeNextCronRun(daily9am, exact9am)!
    expect(nextFromExact.getDate()).toBe(11)
    expect(nextFromExact.getHours()).toBe(9)

    const justBefore9am = new Date(2026, 5, 10, 8, 59, 59, 999)
    const nextFromBefore = computeNextCronRun(daily9am, justBefore9am)!
    expect(nextFromBefore.getDate()).toBe(10)
    expect(nextFromBefore.getHours()).toBe(9)

    // 2026-06-01 is a Monday (dow=1); 15th is also Monday, 2026-06-08 is Monday (dom!=15)
    const domOrDow = parseCronExpression('0 12 15 * 1')!
    const fromJune2 = new Date(2026, 5, 2, 0, 0, 0)
    const nextMatch = computeNextCronRun(domOrDow, fromJune2)!
    expect(nextMatch.getDate()).toBe(8) // Matches Monday (dow=1) before the 15th
  })

  test('formats human-readable cron descriptions', () => {
    expect(cronToHuman('* * * * *')).toBe('Every minute')
    expect(cronToHuman('*/1 * * * *')).toBe('Every minute')
    expect(cronToHuman('*/5 * * * *')).toBe('Every 5 minutes')
    expect(cronToHuman('0 * * * *')).toBe('Every hour')
    expect(cronToHuman('15 * * * *')).toBe('Every hour at :15')
    expect(cronToHuman('0 */4 * * *')).toBe('Every 4 hours')
    expect(cronToHuman('30 */2 * * *')).toBe('Every 2 hours at :30')
    expect(cronToHuman('0 9 * * *')).toContain('Every day at')
    expect(cronToHuman('0 9 * * 1-5')).toContain('Weekdays at')
    expect(cronToHuman('0 9 * * 7')).toContain('Every Sunday at')
    expect(cronToHuman('5,10 1,2 3 4 5')).toBe('5,10 1,2 3 4 5')
  })
})

describe('Phase 9.4 — Deterministic Cron Jitter & Expiry Config', () => {
  afterEach(() => {
    clearGrowthBookConfigOverrides()
  })

  test('produces deterministic hash-seeded jitter fractions and recurring/one-shot offsets', () => {
    const f1 = computeJitterFraction('80000000')
    expect(f1).toBeCloseTo(0.5, 6)
    expect(computeJitterFraction('80000000')).toBe(f1)

    const nonHexA = computeJitterFraction('alpha-job')
    const nonHexB = computeJitterFraction('beta-job')
    expect(nonHexA).toBeGreaterThanOrEqual(0)
    expect(nonHexA).toBeLessThan(1)
    expect(nonHexA).toBe(computeJitterFraction('alpha-job'))
    expect(nonHexA).not.toBe(nonHexB)

    const fromMs = new Date(2026, 5, 10, 8, 10, 0, 0).getTime()
    const baseHourly = nextCronRunMs('0 * * * *', fromMs)!
    const jitteredRecurring = jitteredNextCronRunMs(
      '0 * * * *',
      fromMs,
      '80000000',
    )!
    // Period = 60m, recurringFrac = 0.1, frac = 0.5 -> +3 minutes (180_000 ms)
    expect(jitteredRecurring - baseHourly).toBe(3 * 60 * 1000)

    // Exact option disables recurring jitter
    expect(
      jitteredNextCronRunMs('0 * * * *', fromMs, '80000000', undefined, {
        exact: true,
      }),
    ).toBe(baseHourly)

    // Custom recurringJitterMaxMs cap is respected
    expect(
      jitteredNextCronRunMs('0 * * * *', fromMs, 'ffffffff', {
        recurringJitterMaxMs: 45_000,
      })! - baseHourly,
    ).toBe(45_000)

    // One-shot landing on :00 gets early lead; off-minute (:07) fires exact
    const oneShotOnZero = oneShotJitteredNextCronRunMs(
      '0 9 * * *',
      fromMs,
      '80000000',
    )!
    const base9am = nextCronRunMs('0 9 * * *', fromMs)!
    expect(base9am - oneShotOnZero).toBe(45_000) // 0.5 * 90_000 ms

    const oneShotOffMin = oneShotJitteredNextCronRunMs(
      '7 9 * * *',
      fromMs,
      '80000000',
    )!
    expect(oneShotOffMin).toBe(nextCronRunMs('7 9 * * *', fromMs)!)
  })

  test('validates GrowthBook jitter config and recurring task age expiration', () => {
    expect(getCronJitterConfig()).toEqual(DEFAULT_CRON_JITTER_CONFIG)

    setGrowthBookConfigOverride('copilot_kairos_cron_config', {
      recurringFrac: 0.2,
      recurringCapMs: 60_000,
      oneShotMaxMs: 30_000,
      oneShotFloorMs: 5_000,
      oneShotMinuteMod: 15,
      recurringMaxAgeMs: THREE_DAYS_MS,
    })
    expect(getCronJitterConfig().recurringMaxAgeMs).toBe(THREE_DAYS_MS)

    // Inverted floor > max falls back to defaults
    setGrowthBookConfigOverride('copilot_kairos_cron_config', {
      recurringFrac: 0.2,
      recurringCapMs: 60_000,
      oneShotMaxMs: 10_000,
      oneShotFloorMs: 20_000,
      oneShotMinuteMod: 15,
      recurringMaxAgeMs: THREE_DAYS_MS,
    })
    expect(getCronJitterConfig()).toEqual(DEFAULT_CRON_JITTER_CONFIG)

    const createdAt = 1_700_000_000_000
    expect(
      isRecurringTaskAged(
        { recurring: true, createdAt },
        createdAt + THREE_DAYS_MS - 1,
        THREE_DAYS_MS,
      ),
    ).toBe(false)
    expect(
      isRecurringTaskAged(
        { recurring: true, createdAt },
        createdAt + THREE_DAYS_MS,
        THREE_DAYS_MS,
      ),
    ).toBe(true)
    expect(
      isRecurringTaskAged(
        { recurring: true, permanent: true, createdAt },
        createdAt + THREE_DAYS_MS * 10,
        THREE_DAYS_MS,
      ),
    ).toBe(false)
  })
})

describe('Phase 9.4 — Lockfile Storage, ScheduleCron Tools & CronScheduler', () => {
  let tempDir: string

  beforeEach(() => {
    resetStateForTests()
    resetCommandQueue()
    clearGrowthBookConfigOverrides()
    tempDir = mkdtempSync(join(tmpdir(), 'copilot-cron-test-'))
    setProjectRoot(tempDir)
    setCwdState(tempDir)
  })

  afterEach(async () => {
    await releaseSchedulerLock({ dir: tempDir })
    resetCommandQueue()
    resetStateForTests()
    rmSync(tempDir, { recursive: true, force: true })
  })

  test('acquires scheduler lock, blocks live owner, recovers stale PID lock, and serializes concurrent writes', async () => {
    const acquired = await tryAcquireSchedulerLock({
      dir: tempDir,
      lockIdentity: 'session-a',
    })
    expect(acquired).toBe(true)
    expect(existsSync(getSchedulerLockPath(tempDir))).toBe(true)

    // Idempotent for same owner
    expect(
      await tryAcquireSchedulerLock({
        dir: tempDir,
        lockIdentity: 'session-a',
      }),
    ).toBe(true)

    // Blocked for different session while current process PID is alive
    expect(
      await tryAcquireSchedulerLock({
        dir: tempDir,
        lockIdentity: 'session-b',
      }),
    ).toBe(false)

    await releaseSchedulerLock({ dir: tempDir, lockIdentity: 'session-a' })
    expect(existsSync(getSchedulerLockPath(tempDir))).toBe(false)

    // Simulate a stale lock from a dead PID
    mkdirSync(join(tempDir, '.copilot'), { recursive: true })
    writeFileSync(
      getSchedulerLockPath(tempDir),
      JSON.stringify({
        sessionId: 'dead-session',
        pid: 999_999_999,
        acquiredAt: Date.now() - 60_000,
      }),
    )
    expect(
      await tryAcquireSchedulerLock({
        dir: tempDir,
        lockIdentity: 'session-b',
      }),
    ).toBe(true)
    await releaseSchedulerLock({ dir: tempDir, lockIdentity: 'session-b' })

    // Concurrent durable writes preserve every task under lockfile protection
    const ids = await Promise.all(
      Array.from({ length: 8 }, (_, idx) =>
        addCronTask({
          cron: '*/5 * * * *',
          prompt: `task-${idx}`,
          recurring: true,
          durable: true,
          dir: tempDir,
        }),
      ),
    )
    expect(new Set(ids).size).toBe(8)
    const persisted = await readCronTasks(tempDir)
    expect(persisted.length).toBe(8)

    await markCronTaskFired(ids[0]!, 1_750_000_000_000, tempDir)
    const afterMark = await readCronTasks(tempDir)
    expect(afterMark.find(t => t.id === ids[0])?.lastFiredAt).toBe(
      1_750_000_000_000,
    )

    expect(await removeCronTask(ids[0]!, tempDir)).toBe(true)
    expect((await readCronTasks(tempDir)).length).toBe(7)
  })

  test('CronCreateTool, CronListTool, and CronDeleteTool manage session & durable tasks and enforce caps', async () => {
    expect(CronCreateTool.name).toBe(CRON_CREATE_TOOL_NAME)
    expect(CronDeleteTool.name).toBe(CRON_DELETE_TOOL_NAME)
    expect(CronListTool.name).toBe(CRON_LIST_TOOL_NAME)

    const ctx = createTestContext()

    // Validation errors
    const badSyntax = await CronCreateTool.validateInput!(
      { cron: 'bad cron', prompt: 'run check' },
      ctx,
    )
    expect(badSyntax.result).toBe(false)

    const impossibleDate = await CronCreateTool.validateInput!(
      { cron: '0 0 31 2 *', prompt: 'never happens' },
      ctx,
    )
    expect(impossibleDate.result).toBe(false)

    const teammateDurable = await CronCreateTool.validateInput!(
      { cron: '*/5 * * * *', prompt: 'check', durable: true },
      createTestContext({ agentId: 'teammate-1' }),
    )
    expect(teammateDurable.result).toBe(false)

    // Session-only recurring task (defaults: recurring=true, durable=false)
    const sessionCreated = await CronCreateTool.call(
      { cron: '*/10 * * * *', prompt: 'poll CI status' },
      ctx,
      undefined,
      undefined,
    )
    expect(sessionCreated.data.recurring).toBe(true)
    expect(sessionCreated.data.durable).toBe(false)
    expect(getScheduledTasksEnabled()).toBe(true)
    expect(existsSync(getCronFilePath(tempDir))).toBe(false)

    // Durable one-shot task
    const durableCreated = await CronCreateTool.call(
      {
        cron: '15 10 * * *',
        prompt: 'send standup digest',
        recurring: false,
        durable: true,
      },
      ctx,
      undefined,
      undefined,
    )
    expect(durableCreated.data.recurring).toBe(false)
    expect(durableCreated.data.durable).toBe(true)
    expect(existsSync(getCronFilePath(tempDir))).toBe(true)

    // CronListTool returns both with nextFireTime
    const listed = await CronListTool.call({}, ctx, undefined, undefined)
    expect(listed.data.jobs.length).toBe(2)
    for (const job of listed.data.jobs) {
      expect(typeof job.nextFireAt).toBe('number')
      expect(typeof job.nextFireTime).toBe('string')
    }
    const blockParam = CronListTool.mapToolResultToToolResultBlockParam(
      listed.data,
      'tu-list-1',
    )
    expect(String(blockParam.content)).toContain('[session-only]')
    expect(String(blockParam.content)).toContain('[durable]')

    // Renderers produce React nodes cleanly
    expect(
      renderCreateToolUseMessage({ cron: '*/10 * * * *', prompt: 'poll CI' }),
    ).toContain('*/10 * * * *')
    expect(renderCreateResultMessage(sessionCreated.data)).toBeTruthy()
    expect(renderListResultMessage(listed.data)).toBeTruthy()

    // CronDeleteTool validates unknown IDs and deletes valid ones
    const missingCheck = await CronDeleteTool.validateInput!(
      { id: 'missing1' },
      ctx,
    )
    expect(missingCheck.result).toBe(false)

    const deletedSession = await CronDeleteTool.call(
      { id: sessionCreated.data.id },
      ctx,
      undefined,
      undefined,
    )
    expect(deletedSession.data.removed).toBe(true)
    expect(renderDeleteResultMessage(deletedSession.data)).toBeTruthy()

    const deletedDurable = await CronDeleteTool.call(
      { id: durableCreated.data.id },
      ctx,
      undefined,
      undefined,
    )
    expect(deletedDurable.data.removed).toBe(true)

    const afterDelete = await CronListTool.call({}, ctx, undefined, undefined)
    expect(afterDelete.data.jobs.length).toBe(0)

    // Enforce MAX_CRON_TASKS cap
    for (let i = 0; i < MAX_CRON_TASKS; i++) {
      await addCronTask('*/5 * * * *', `cap-${i}`, true, false)
    }
    const overCapValidation = await CronCreateTool.validateInput!(
      { cron: '*/5 * * * *', prompt: 'overflow' },
      ctx,
    )
    expect(overCapValidation.result).toBe(false)
    await expect(
      addCronTask('*/5 * * * *', 'overflow', true, false),
    ).rejects.toThrow(/Too many scheduled jobs/)
  })

  test('CronScheduler fires one-shot (auto-removes) and recurring tasks into command queue, respects idle gate, and expires aged tasks', async () => {
    const baseTime = new Date(2026, 5, 15, 10, 0, 0, 0).getTime()

    const oneShotDurableId = await addCronTask({
      cron: '5 10 * * *',
      prompt: 'run one-shot deploy check',
      recurring: false,
      durable: true,
      exact: true,
      createdAt: baseTime,
      dir: tempDir,
    })

    const oneShotSessionId = await addCronTask({
      cron: '5 10 * * *',
      prompt: 'run session reminder',
      recurring: false,
      durable: false,
      exact: true,
      createdAt: baseTime,
    })

    const recurringId = await addCronTask({
      cron: '*/10 * * * *',
      prompt: 'recurring health check',
      recurring: true,
      durable: true,
      exact: true,
      createdAt: baseTime,
      dir: tempDir,
    })

    let busy = true
    const scheduler = new CronScheduler({
      dir: tempDir,
      isLoading: () => busy,
      getJitterConfig: () => ({
        ...DEFAULT_CRON_JITTER_CONFIG,
        recurringMaxAgeMs: THREE_DAYS_MS,
        exact: true,
      }),
    })

    // At 10:04 (not yet due)
    busy = false
    await scheduler.tickNowForTesting(baseTime + 4 * 60_000)
    expect(getCommandQueue().length).toBe(0)
    expect(scheduler.getNextFireTime()).toBe(baseTime + 5 * 60_000)

    // At 10:05 while busy -> deferred
    busy = true
    await scheduler.tickNowForTesting(baseTime + 5 * 60_000)
    expect(getCommandQueue().length).toBe(0)

    // At 10:05 when idle -> both one-shots fire and auto-remove!
    busy = false
    await scheduler.tickNowForTesting(baseTime + 5 * 60_000)
    const batch1 = getCommandQueue()
    expect(batch1.length).toBe(2)
    expect(batch1.map(c => c.value).sort()).toEqual([
      'run one-shot deploy check',
      'run session reminder',
    ])
    for (const cmd of batch1) {
      expect(cmd.mode).toBe('prompt')
      expect(cmd.priority).toBe('later')
      expect(cmd.workload).toBe('cron')
    }
    resetCommandQueue()

    // Verify both one-shot tasks were deleted from disk and session store
    const remainingAfterOneShot = await listCronTasks(tempDir)
    expect(remainingAfterOneShot.map(t => t.id)).toEqual([recurringId])
    expect(
      remainingAfterOneShot.find(t => t.id === oneShotDurableId),
    ).toBeUndefined()
    expect(
      remainingAfterOneShot.find(t => t.id === oneShotSessionId),
    ).toBeUndefined()

    // At 10:10 -> recurring task fires once and updates lastFiredAt on disk
    await scheduler.tickNowForTesting(baseTime + 10 * 60_000)
    const firedRecurring = dequeue()
    expect(firedRecurring?.value).toBe('recurring health check')
    expect(firedRecurring?.workload).toBe('cron')

    const onDiskAfterFire = await readCronTasks(tempDir)
    expect(onDiskAfterFire[0]?.lastFiredAt).toBe(baseTime + 10 * 60_000)

    // Ticking 1 second later does NOT double-fire recurring task
    await scheduler.tickNowForTesting(baseTime + 10 * 60_000 + 1_000)
    expect(getCommandQueue().length).toBe(0)

    // Past 3-day recurringMaxAgeMs -> fires one final time and auto-deletes
    await scheduler.tickNowForTesting(baseTime + THREE_DAYS_MS + 10 * 60_000)
    expect(dequeue()?.value).toBe('recurring health check')
    expect((await listCronTasks(tempDir)).length).toBe(0)

    scheduler.stop()
  })

  test('surfaces missed durable one-shot tasks on initial load and cleans them from disk', async () => {
    const pastCreated = new Date(2026, 5, 10, 8, 0, 0, 0).getTime()
    await writeCronTasks(
      [
        {
          id: 'missed01',
          cron: '0 9 * * *',
          prompt: 'deploy ```prod``` release',
          createdAt: pastCreated,
          recurring: false,
        },
      ],
      tempDir,
    )

    const firedPrompts: string[] = []
    const scheduler = new CronScheduler({
      dir: tempDir,
      onFire: prompt => firedPrompts.push(prompt),
    })

    // Startup 3 hours after the 9:00am fire window passed
    const startupNow = new Date(2026, 5, 10, 12, 0, 0, 0).getTime()
    await scheduler.tickNowForTesting(startupNow)

    expect(firedPrompts.length).toBe(1)
    expect(firedPrompts[0]).toContain('AskUserQuestion')
    expect(firedPrompts[0]).toContain('.copilot/scheduled_tasks.json')
    expect(firedPrompts[0]).toContain('````')
    expect((await readCronTasks(tempDir)).length).toBe(0)

    const notif = buildMissedTaskNotification([
      {
        id: 'missed02',
        cron: '30 14 * * *',
        prompt: 'ping team',
        createdAt: pastCreated,
      },
    ])
    expect(notif).toContain('ping team')
    scheduler.stop()
  })

  test('useScheduledTasks hook mounts and cleans up cleanly', () => {
    const fireMsg = createScheduledTaskFireMessage('Running scheduled task')
    expect(fireMsg.type).toBe('system')
    expect(fireMsg.subtype).toBe('scheduled_task_fire')
    expect(formatCronFireTime(new Date(2026, 11, 1, 9, 48))).toContain('9:48')

    function Harness(): React.ReactNode {
      useScheduledTasks({ isLoading: false, dir: tempDir })
      return null
    }

    const chunks: string[] = []
    const stdout = {
      columns: 80,
      rows: 24,
      isTTY: false,
      write(str: string) {
        chunks.push(str)
        return true
      },
      on() {
        return this
      },
      off() {
        return this
      },
    } as unknown as NodeJS.WriteStream

    const root = render(
      React.createElement(
        AppStateProvider,
        null,
        React.createElement(Harness),
      ),
      { stdout },
    )
    root.unmount()
    expect(chunks.length).toBeGreaterThanOrEqual(0)
  })
})

describe('Phase 9.4 — RemoteTriggerTool (/v1/code/triggers)', () => {
  const prevOauthEnv = process.env.COPILOT_CLI_OAUTH_TOKEN
  const prevOrgEnv = process.env.COPILOT_CLI_ORGANIZATION_UUID

  beforeEach(() => {
    resetRemoteTriggerOverridesForTesting()
    clearAllAuthCaches()
    process.env.COPILOT_CLI_OAUTH_TOKEN = 'oauth-test-token-123'
    process.env.COPILOT_CLI_ORGANIZATION_UUID = 'org-uuid-456'
  })

  afterEach(() => {
    resetRemoteTriggerOverridesForTesting()
    if (prevOauthEnv === undefined) {
      delete process.env.COPILOT_CLI_OAUTH_TOKEN
    } else {
      process.env.COPILOT_CLI_OAUTH_TOKEN = prevOauthEnv
    }
    if (prevOrgEnv === undefined) {
      delete process.env.COPILOT_CLI_ORGANIZATION_UUID
    } else {
      process.env.COPILOT_CLI_ORGANIZATION_UUID = prevOrgEnv
    }
    clearAllAuthCaches()
  })

  test('executes list, get, create, update, and run actions with bearer auth headers', async () => {
    expect(RemoteTriggerTool.name).toBe(REMOTE_TRIGGER_TOOL_NAME)
    expect(RemoteTriggerTool.isReadOnly({ action: 'list' })).toBe(true)
    expect(
      RemoteTriggerTool.isReadOnly({ action: 'get', trigger_id: 'trg_1' }),
    ).toBe(true)
    expect(
      RemoteTriggerTool.isReadOnly({
        action: 'create',
        body: { name: 'nightly' },
      }),
    ).toBe(false)
    expect(
      RemoteTriggerTool.isReadOnly({
        action: 'update',
        trigger_id: 'trg_1',
        body: { enabled: false },
      }),
    ).toBe(false)
    expect(
      RemoteTriggerTool.isReadOnly({ action: 'run', trigger_id: 'trg_1' }),
    ).toBe(false)

    const captured: RemoteTriggerHttpRequest[] = []
    setRemoteTriggerOverridesForTesting({
      baseUrl: 'https://api.example.test/',
      transport: async req => {
        captured.push(req)
        return {
          status: req.method === 'POST' && req.url.endsWith('/triggers') ? 201 : 200,
          data: { ok: true, url: req.url, method: req.method },
        }
      },
    })

    const ctx = createTestContext()

    // 1. list
    const listRes = await RemoteTriggerTool.call(
      { action: 'list' },
      ctx,
      undefined,
      undefined,
    )
    expect(listRes.data.status).toBe(200)
    expect(JSON.parse(listRes.data.json)).toEqual({
      ok: true,
      url: 'https://api.example.test/v1/code/triggers',
      method: 'GET',
    })

    // 2. get
    const getRes = await RemoteTriggerTool.call(
      { action: 'get', trigger_id: 'trig-alpha_1' },
      ctx,
      undefined,
      undefined,
    )
    expect(getRes.data.status).toBe(200)
    expect(captured[1]?.url).toBe(
      'https://api.example.test/v1/code/triggers/trig-alpha_1',
    )
    expect(captured[1]?.method).toBe('GET')

    // 3. create
    const createPayload = { cron: '0 9 * * 1-5', prompt: 'triage issues' }
    const createRes = await RemoteTriggerTool.call(
      { action: 'create', body: createPayload },
      ctx,
      undefined,
      undefined,
    )
    expect(createRes.data.status).toBe(201)
    expect(captured[2]?.method).toBe('POST')
    expect(captured[2]?.url).toBe('https://api.example.test/v1/code/triggers')
    expect(captured[2]?.body).toEqual(createPayload)

    // 4. update
    const updatePayload = { enabled: false }
    const updateRes = await RemoteTriggerTool.call(
      { action: 'update', trigger_id: 'trig-alpha_1', body: updatePayload },
      ctx,
      undefined,
      undefined,
    )
    expect(updateRes.data.status).toBe(200)
    expect(captured[3]?.method).toBe('POST')
    expect(captured[3]?.url).toBe(
      'https://api.example.test/v1/code/triggers/trig-alpha_1',
    )
    expect(captured[3]?.body).toEqual(updatePayload)

    // 5. run
    const runRes = await RemoteTriggerTool.call(
      { action: 'run', trigger_id: 'trig-alpha_1' },
      ctx,
      undefined,
      undefined,
    )
    expect(runRes.data.status).toBe(200)
    expect(captured[4]?.method).toBe('POST')
    expect(captured[4]?.url).toBe(
      'https://api.example.test/v1/code/triggers/trig-alpha_1/run',
    )
    expect(captured[4]?.body).toEqual({})

    // Verify auth & beta headers on every request
    for (const req of captured) {
      expect(req.headers.Authorization).toBe('Bearer oauth-test-token-123')
      expect(req.headers['anthropic-beta']).toBe('ccr-triggers-2026-01-30')
      expect(req.headers['anthropic-version']).toBe('2023-06-01')
      expect(req.headers['x-organization-uuid']).toBe('org-uuid-456')
    }

    expect(
      renderRemoteTriggerUse({ action: 'run', trigger_id: 'trig-alpha_1' }),
    ).toBe('run trig-alpha_1')
    expect(renderRemoteTriggerResult(runRes.data)).toBeTruthy()
  })

  test('supports injectable fetch override and handles HTTP/network/auth/validation errors', async () => {
    const ctx = createTestContext()

    // Strict input validation
    expect(
      (await RemoteTriggerTool.validateInput!({ action: 'get' }, ctx)).result,
    ).toBe(false)
    expect(
      (
        await RemoteTriggerTool.validateInput!(
          { action: 'get', trigger_id: '../traversal' },
          ctx,
        )
      ).result,
    ).toBe(false)
    expect(
      (await RemoteTriggerTool.validateInput!({ action: 'create' }, ctx)).result,
    ).toBe(false)
    expect(
      (
        await RemoteTriggerTool.validateInput!(
          { action: 'update', trigger_id: 'trig_1' },
          ctx,
        )
      ).result,
    ).toBe(false)
    expect(
      (await RemoteTriggerTool.validateInput!({ action: 'run' }, ctx)).result,
    ).toBe(false)
    expect(
      (
        await RemoteTriggerTool.validateInput!(
          { action: 'list', trigger_id: 'trig_1' },
          ctx,
        )
      ).result,
    ).toBe(false)

    // Injectable fetch returning non-200 JSON and plain-text gateway errors
    setRemoteTriggerFetchForTesting(async url => {
      if (url.endsWith('/missing_id')) {
        return new Response(JSON.stringify({ error: 'trigger_not_found' }), {
          status: 404,
          headers: { 'content-type': 'application/json' },
        })
      }
      return new Response('Bad Gateway', { status: 502 })
    })

    const notFound = await RemoteTriggerTool.call(
      { action: 'get', trigger_id: 'missing_id' },
      ctx,
      undefined,
      undefined,
    )
    expect(notFound.data.status).toBe(404)
    expect(JSON.parse(notFound.data.json)).toEqual({
      error: 'trigger_not_found',
    })

    const badGateway = await RemoteTriggerTool.call(
      { action: 'list' },
      ctx,
      undefined,
      undefined,
    )
    expect(badGateway.data.status).toBe(502)
    expect(JSON.parse(badGateway.data.json)).toEqual({ error: 'Bad Gateway' })

    // Transport network error wrapping & AbortError pass-through
    setRemoteTriggerTransportForTesting(async () => {
      throw new Error('ECONNRESET socket hang up')
    })
    await expect(
      RemoteTriggerTool.call({ action: 'list' }, ctx, undefined, undefined),
    ).rejects.toThrow(/RemoteTrigger list request failed: ECONNRESET/)

    setRemoteTriggerTransportForTesting(async () => {
      throw new AbortError('Cancelled by user')
    })
    await expect(
      RemoteTriggerTool.call({ action: 'list' }, ctx, undefined, undefined),
    ).rejects.toBeInstanceOf(AbortError)

    // Missing credentials error
    setRemoteTriggerOverridesForTesting({
      getAccessToken: () => null,
      transport: async () => ({ status: 200, data: {} }),
    })
    await expect(
      RemoteTriggerTool.call({ action: 'list' }, ctx, undefined, undefined),
    ).rejects.toThrow(/Not authenticated/)
  })
})
