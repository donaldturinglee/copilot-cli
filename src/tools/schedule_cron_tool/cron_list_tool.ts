/**
 * `CronListTool` (`CronList`):
 * Lists active session-only and durable scheduled cron tasks along with their
 * human-readable schedule and next scheduled fire time.
 */

import type { ToolResultBlockParam } from '@anthropic-ai/sdk/resources/messages.mjs'
import { z } from 'zod/v4'
import { buildTool, type ToolUseContext } from '../../tool.js'
import { cronToHuman } from '../../utilities/cron.js'
import {
  getCronJitterConfig,
  jitteredNextCronRunMs,
  oneShotJitteredNextCronRunMs,
} from '../../utilities/cron_jitter_config.js'
import { type CronTask, listCronTasks } from '../../utilities/cron_tasks.js'
import { lazySchema } from '../../utilities/lazy_schema.js'
import { truncate } from '../../utilities/truncate.js'
import { CRON_LIST_TOOL_NAME } from './constants.js'
import {
  buildCronListPrompt,
  CRON_LIST_DESCRIPTION,
  isDurableCronEnabled,
  isKairosCronEnabled,
} from './prompt.js'
import { renderListResultMessage, renderListToolUseMessage } from './ui.js'

export type CronListInput = Record<string, never>

export type CronJobSummary = {
  id: string
  cron: string
  humanSchedule: string
  prompt: string
  recurring?: boolean
  durable?: boolean
  nextFireAt: number | null
  nextFireTime: string | null
}

export type CronListOutput = {
  jobs: CronJobSummary[]
}

export type ListOutput = CronListOutput

const inputSchema = lazySchema(
  (): z.ZodType<CronListInput> =>
    z.strictObject({}) as unknown as z.ZodType<CronListInput>,
)

const outputSchema = lazySchema(
  (): z.ZodType<CronListOutput> =>
    z.object({
      jobs: z.array(
        z.object({
          id: z.string(),
          cron: z.string(),
          humanSchedule: z.string(),
          prompt: z.string(),
          recurring: z.boolean().optional(),
          durable: z.boolean().optional(),
          nextFireAt: z.number().nullable(),
          nextFireTime: z.string().nullable(),
        }),
      ),
    }),
)

function computeTaskNextFireAt(task: CronTask, nowMs: number): number | null {
  const jitterCfg = getCronJitterConfig()
  const isDurable = task.durable !== false
  if (task.recurring) {
    const anchor = task.lastFiredAt ?? task.createdAt
    const fromAnchor = jitteredNextCronRunMs(
      task.cron,
      anchor,
      task.id,
      jitterCfg,
      { exact: task.exact, durable: isDurable },
    )
    if (fromAnchor !== null && fromAnchor >= nowMs) {
      return fromAnchor
    }
    return jitteredNextCronRunMs(task.cron, nowMs, task.id, jitterCfg, {
      exact: task.exact,
      durable: isDurable,
    })
  }
  const oneShot = oneShotJitteredNextCronRunMs(
    task.cron,
    task.createdAt,
    task.id,
    jitterCfg,
    { exact: task.exact, durable: isDurable },
  )
  if (oneShot !== null && oneShot >= nowMs) {
    return oneShot
  }
  return oneShotJitteredNextCronRunMs(task.cron, nowMs, task.id, jitterCfg, {
    exact: task.exact,
    durable: isDurable,
  })
}

export const CronListTool = buildTool<CronListInput, CronListOutput>({
  name: CRON_LIST_TOOL_NAME,
  searchHint: 'list active cron jobs',
  maxResultSizeChars: 100_000,
  shouldDefer: true,
  get inputSchema(): z.ZodType<CronListInput> {
    return inputSchema()
  },
  get outputSchema(): z.ZodType<CronListOutput> {
    return outputSchema()
  },
  isEnabled() {
    return isKairosCronEnabled()
  },
  isConcurrencySafe() {
    return true
  },
  isReadOnly() {
    return true
  },
  async description() {
    return CRON_LIST_DESCRIPTION
  },
  async prompt() {
    return buildCronListPrompt(isDurableCronEnabled())
  },
  async call(_input: CronListInput, context: ToolUseContext) {
    const now = Date.now()
    const allTasks = await listCronTasks()
    const visibleTasks = context?.agentId
      ? allTasks.filter(t => t.agentId === context.agentId)
      : allTasks

    const jobs: CronJobSummary[] = visibleTasks.map(task => {
      const nextFireAt = computeTaskNextFireAt(task, now)
      return {
        id: task.id,
        cron: task.cron,
        humanSchedule: cronToHuman(task.cron),
        prompt: task.prompt,
        ...(task.recurring ? { recurring: true } : { recurring: false }),
        ...(task.durable === false ? { durable: false } : { durable: true }),
        nextFireAt,
        nextFireTime:
          nextFireAt !== null ? new Date(nextFireAt).toISOString() : null,
      }
    })

    return { data: { jobs } }
  },
  mapToolResultToToolResultBlockParam(
    output,
    toolUseId,
  ): ToolResultBlockParam {
    return {
      tool_use_id: toolUseId,
      type: 'tool_result',
      content:
        output.jobs.length > 0
          ? output.jobs
              .map(
                job =>
                  `${job.id} — ${job.humanSchedule}${job.recurring ? ' (recurring)' : ' (one-shot)'}${job.durable === false ? ' [session-only]' : ' [durable]'}${job.nextFireTime ? ` (next: ${job.nextFireTime})` : ''}: ${truncate(job.prompt, 80, { preferTruncationOnSpace: true })}`,
              )
              .join('\n')
          : 'No scheduled jobs.',
    }
  },
  renderToolUseMessage: renderListToolUseMessage,
  renderToolResultMessage: renderListResultMessage,
})
