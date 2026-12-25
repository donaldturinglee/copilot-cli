/**
 * Prompts, descriptions, and runtime feature gates for `CronCreate`,
 * `CronDelete`, and `CronList`.
 */

import { getFeatureValueCachedWithRefresh } from '../../services/analytics/growthbook.js'
import { DEFAULT_CRON_JITTER_CONFIG } from '../../utilities/cron_jitter_config.js'
import { isEnvTruthy } from '../../utilities/env_utils.js'
import {
  CRON_CREATE_TOOL_NAME,
  CRON_DELETE_TOOL_NAME,
  CRON_LIST_TOOL_NAME,
} from './constants.js'

export { CRON_CREATE_TOOL_NAME, CRON_DELETE_TOOL_NAME, CRON_LIST_TOOL_NAME }

const KAIROS_CRON_REFRESH_MS = 5 * 60 * 1000

export const DEFAULT_MAX_AGE_DAYS =
  DEFAULT_CRON_JITTER_CONFIG.recurringMaxAgeMs / (24 * 60 * 60 * 1000)

/**
 * Runtime gate for the cron scheduling system. Enabled by default unless
 * disabled via `COPILOT_CLI_DISABLE_CRON` / `CLAUDE_CODE_DISABLE_CRON` or the
 * `tengu_kairos_cron` GrowthBook killswitch.
 */
export function isKairosCronEnabled(): boolean {
  if (
    isEnvTruthy(process.env.COPILOT_CLI_DISABLE_CRON) ||
    isEnvTruthy(process.env.COPILOT_CLI_DISABLE_CRON)
  ) {
    return false
  }
  return getFeatureValueCachedWithRefresh(
    'copilot_kairos_cron',
    true,
    KAIROS_CRON_REFRESH_MS,
  )
}

/**
 * Kill switch for disk-persistent (`durable: true`) cron tasks. When false,
 * `CronCreate` coerces tasks to session-only (`durable: false`).
 */
export function isDurableCronEnabled(): boolean {
  return getFeatureValueCachedWithRefresh(
    'copilot_kairos_cron_durable',
    true,
    KAIROS_CRON_REFRESH_MS,
  )
}

export function buildCronCreateDescription(durableEnabled: boolean): string {
  return durableEnabled
    ? 'Schedule a prompt to run at a future time — either recurring on a cron schedule, or once at a specific time. Pass durable: true to persist to .copilot/scheduled_tasks.json; otherwise session-only.'
    : 'Schedule a prompt to run at a future time within this session — either recurring on a cron schedule, or once at a specific time.'
}

export function buildCronCreatePrompt(durableEnabled: boolean): string {
  const durabilitySection = durableEnabled
    ? `## Durability

By default (durable: false) the job lives only in this session — nothing is written to disk, and the job is gone when Copilot CLI exits. Pass durable: true to write to .copilot/scheduled_tasks.json so the job survives restarts. Only use durable: true when the user explicitly asks for the task to persist across sessions.`
    : `## Session-only

Jobs live only in this session — nothing is written to disk, and the job is gone when Copilot CLI exits.`

  const durableRuntimeNote = durableEnabled
    ? 'Durable jobs persist to .copilot/scheduled_tasks.json and survive session restarts. One-shot durable tasks missed while closed are surfaced for catch-up. Session-only jobs die with the process. '
    : ''

  return `Schedule a prompt to be enqueued at a future time. Use for both recurring schedules and one-shot reminders.

Uses standard 5-field cron in the user's local timezone: minute hour day-of-month month day-of-week. "0 9 * * *" means 9am local — no timezone conversion needed.

## One-shot tasks (recurring: false)

For "remind me at X" or "at <time>, do Y" requests — fire once then auto-delete.
Pin minute/hour/day-of-month/month to specific values:
  "remind me at 2:30pm today to check the deploy" -> cron: "30 14 <today_dom> <today_month> *", recurring: false

## Recurring jobs (recurring: true, the default)

For "every N minutes" / "every hour" / "weekdays at 9am" requests:
  "*/5 * * * *" (every 5 min), "7 * * * *" (hourly), "3 9 * * 1-5" (weekdays around 9am local)

## Avoid the :00 and :30 minute marks when the task allows it

When the user's request is approximate, pick a minute that is NOT 0 or 30 so requests spread evenly rather than spiking at :00/:30. Only use minute 0 or 30 when the user names that exact time.

${durabilitySection}

## Runtime behavior

Jobs only fire while the REPL is idle (not mid-query). ${durableRuntimeNote}The scheduler adds small deterministic jitter: recurring tasks fire up to 10% of their period late (max 15 min); one-shot tasks landing on :00 or :30 fire up to 90 s early.

Recurring tasks auto-expire after ${DEFAULT_MAX_AGE_DAYS} days — they fire one final time, then are deleted.

Returns a job ID you can pass to ${CRON_DELETE_TOOL_NAME}.`
}

export const CRON_DELETE_DESCRIPTION = 'Cancel a scheduled cron job by ID'

export function buildCronDeletePrompt(durableEnabled: boolean): string {
  return durableEnabled
    ? `Cancel a cron job previously scheduled with ${CRON_CREATE_TOOL_NAME}. Removes it from .copilot/scheduled_tasks.json (durable jobs) or the in-memory session store (session-only jobs).`
    : `Cancel a cron job previously scheduled with ${CRON_CREATE_TOOL_NAME}. Removes it from the in-memory session store.`
}

export const CRON_LIST_DESCRIPTION = 'List scheduled cron jobs'

export function buildCronListPrompt(durableEnabled: boolean): string {
  return durableEnabled
    ? `List all cron jobs scheduled via ${CRON_CREATE_TOOL_NAME}, both durable (.copilot/scheduled_tasks.json) and session-only, with their next scheduled fire time.`
    : `List all cron jobs scheduled via ${CRON_CREATE_TOOL_NAME} in this session, with their next scheduled fire time.`
}
