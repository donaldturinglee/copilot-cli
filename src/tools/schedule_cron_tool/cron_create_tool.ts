/**
 * `CronCreateTool` (`CronCreate`):
 * Validates a 5-field cron schedule and creates an in-session or durable
 * scheduled prompt task.
 */

import type { ToolResultBlockParam } from '@anthropic-ai/sdk/resources/messages.mjs'
import { z } from 'zod/v4'
import { setScheduledTasksEnabled } from '../../bootstrap/state.js'
import {
  buildTool,
  type ToolUseContext,
  type ValidationResult,
} from '../../tool.js'
import { cronToHuman, parseCronExpression } from '../../utilities/cron.js'
import {
  addCronTask,
  getCronFilePath,
  listCronTasks,
  nextCronRunMs,
} from '../../utilities/cron_tasks.js'
import { lazySchema } from '../../utilities/lazy_schema.js'
import { semanticBoolean } from '../../utilities/semantic_boolean.js'
import { CRON_CREATE_TOOL_NAME, MAX_CRON_JOBS } from './constants.js'
import {
  buildCronCreateDescription,
  buildCronCreatePrompt,
  DEFAULT_MAX_AGE_DAYS,
  isDurableCronEnabled,
  isKairosCronEnabled,
} from './prompt.js'
import { renderCreateResultMessage, renderCreateToolUseMessage } from './ui.js'

export type CronCreateInput = {
  cron: string
  prompt: string
  recurring?: boolean
  durable?: boolean
}

export type CronCreateOutput = {
  id: string
  humanSchedule: string
  recurring: boolean
  durable?: boolean
  nextFireAt?: number | null
}

export type CreateOutput = CronCreateOutput

const inputSchema = lazySchema(
  (): z.ZodType<CronCreateInput> =>
    z.strictObject({
      cron: z
        .string()
        .describe(
          'Standard 5-field cron expression in local time: "M H DoM Mon DoW" (e.g. "*/5 * * * *" = every 5 minutes, "30 14 28 2 *" = Feb 28 at 2:30pm local once).',
        ),
      prompt: z
        .string()
        .describe('The prompt to enqueue at each fire time.'),
      recurring: semanticBoolean(z.boolean().optional()).describe(
        `true (default) = fire on every cron match until deleted or auto-expired after ${DEFAULT_MAX_AGE_DAYS} days. false = fire once at the next match, then auto-delete.`,
      ),
      durable: semanticBoolean(z.boolean().optional()).describe(
        'true = persist to .copilot/scheduled_tasks.json and survive restarts. false (default) = in-memory only, dies when this session ends.',
      ),
    }) as z.ZodType<CronCreateInput>,
)

const outputSchema = lazySchema(
  (): z.ZodType<CronCreateOutput> =>
    z.object({
      id: z.string(),
      humanSchedule: z.string(),
      recurring: z.boolean(),
      durable: z.boolean().optional(),
      nextFireAt: z.number().nullable().optional(),
    }),
)

export const CronCreateTool = buildTool<CronCreateInput, CronCreateOutput>({
  name: CRON_CREATE_TOOL_NAME,
  searchHint: 'schedule a recurring or one-shot prompt',
  maxResultSizeChars: 100_000,
  shouldDefer: true,
  get inputSchema(): z.ZodType<CronCreateInput> {
    return inputSchema()
  },
  get outputSchema(): z.ZodType<CronCreateOutput> {
    return outputSchema()
  },
  isEnabled() {
    return isKairosCronEnabled()
  },
  toAutoClassifierInput(input) {
    return `${input.cron}: ${input.prompt}`
  },
  async description() {
    return buildCronCreateDescription(isDurableCronEnabled())
  },
  async prompt() {
    return buildCronCreatePrompt(isDurableCronEnabled())
  },
  getPath() {
    return getCronFilePath()
  },
  async validateInput(
    input: CronCreateInput,
    context: ToolUseContext,
  ): Promise<ValidationResult> {
    if (!input.prompt || input.prompt.trim().length === 0) {
      return {
        result: false,
        message: 'Prompt must not be empty.',
        errorCode: 5,
      }
    }
    if (!parseCronExpression(input.cron)) {
      return {
        result: false,
        message: `Invalid cron expression '${input.cron}'. Expected 5 fields: M H DoM Mon DoW.`,
        errorCode: 1,
      }
    }
    if (nextCronRunMs(input.cron, Date.now()) === null) {
      return {
        result: false,
        message: `Cron expression '${input.cron}' does not match any valid calendar date.`,
        errorCode: 2,
      }
    }
    const tasks = await listCronTasks()
    if (tasks.length >= MAX_CRON_JOBS) {
      return {
        result: false,
        message: `Too many scheduled jobs (max ${MAX_CRON_JOBS}). Cancel one first.`,
        errorCode: 3,
      }
    }
    if (input.durable && context?.agentId) {
      return {
        result: false,
        message:
          'durable crons are not supported for teammates (teammates do not persist across sessions)',
        errorCode: 4,
      }
    }
    return { result: true }
  },
  async call(
    { cron, prompt, recurring = true, durable = false },
    context: ToolUseContext,
  ) {
    if (!prompt || prompt.trim().length === 0) {
      throw new Error('Prompt must not be empty.')
    }
    const effectiveDurable = durable && isDurableCronEnabled()
    if (effectiveDurable && context?.agentId) {
      throw new Error(
        'durable crons are not supported for teammates (teammates do not persist across sessions)',
      )
    }

    const now = Date.now()
    const id = await addCronTask({
      cron,
      prompt,
      recurring,
      durable: effectiveDurable,
      createdAt: now,
      agentId: context?.agentId,
    })

    setScheduledTasksEnabled(true)

    return {
      data: {
        id,
        humanSchedule: cronToHuman(cron),
        recurring,
        durable: effectiveDurable,
        nextFireAt: nextCronRunMs(cron, now),
      },
    }
  },
  mapToolResultToToolResultBlockParam(
    output,
    toolUseId,
  ): ToolResultBlockParam {
    const where = output.durable
      ? 'Persisted to .copilot/scheduled_tasks.json'
      : 'Session-only (not written to disk, dies when Copilot CLI exits)'
    return {
      tool_use_id: toolUseId,
      type: 'tool_result',
      content: output.recurring
        ? `Scheduled recurring job ${output.id} (${output.humanSchedule}). ${where}. Auto-expires after ${DEFAULT_MAX_AGE_DAYS} days. Use CronDelete to cancel sooner.`
        : `Scheduled one-shot task ${output.id} (${output.humanSchedule}). ${where}. It will fire once then auto-delete.`,
    }
  },
  renderToolUseMessage: renderCreateToolUseMessage,
  renderToolResultMessage: renderCreateResultMessage,
})
