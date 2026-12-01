/**
 * `CronDeleteTool` (`CronDelete`):
 * Cancels an active session-only or durable scheduled cron task by ID.
 */

import type { ToolResultBlockParam } from '@anthropic-ai/sdk/resources/messages.mjs'
import { z } from 'zod/v4'
import {
  buildTool,
  type ToolUseContext,
  type ValidationResult,
} from '../../tool.js'
import {
  getCronFilePath,
  listCronTasks,
  removeCronTask,
} from '../../utilities/cron_tasks.js'
import { lazySchema } from '../../utilities/lazy_schema.js'
import { CRON_DELETE_TOOL_NAME } from './constants.js'
import {
  buildCronDeletePrompt,
  CRON_DELETE_DESCRIPTION,
  isDurableCronEnabled,
  isKairosCronEnabled,
} from './prompt.js'
import { renderDeleteResultMessage, renderDeleteToolUseMessage } from './ui.js'

export type CronDeleteInput = {
  id: string
}

export type CronDeleteOutput = {
  id: string
  removed?: boolean
}

export type DeleteOutput = CronDeleteOutput

const inputSchema = lazySchema(
  (): z.ZodType<CronDeleteInput> =>
    z.strictObject({
      id: z.string().min(1).describe('Job ID returned by CronCreate.'),
    }),
)

const outputSchema = lazySchema(
  (): z.ZodType<CronDeleteOutput> =>
    z.object({
      id: z.string(),
      removed: z.boolean().optional(),
    }),
)

export const CronDeleteTool = buildTool<CronDeleteInput, CronDeleteOutput>({
  name: CRON_DELETE_TOOL_NAME,
  searchHint: 'cancel a scheduled cron job',
  maxResultSizeChars: 100_000,
  shouldDefer: true,
  get inputSchema(): z.ZodType<CronDeleteInput> {
    return inputSchema()
  },
  get outputSchema(): z.ZodType<CronDeleteOutput> {
    return outputSchema()
  },
  isEnabled() {
    return isKairosCronEnabled()
  },
  toAutoClassifierInput(input) {
    return input.id
  },
  async description() {
    return CRON_DELETE_DESCRIPTION
  },
  async prompt() {
    return buildCronDeletePrompt(isDurableCronEnabled())
  },
  getPath() {
    return getCronFilePath()
  },
  async validateInput(
    input: CronDeleteInput,
    context: ToolUseContext,
  ): Promise<ValidationResult> {
    const tasks = await listCronTasks()
    const task = tasks.find(t => t.id === input.id)
    if (!task) {
      return {
        result: false,
        message: `No scheduled job with id '${input.id}'`,
        errorCode: 1,
      }
    }
    if (context?.agentId && task.agentId !== context.agentId) {
      return {
        result: false,
        message: `Cannot delete cron job '${input.id}': owned by another agent`,
        errorCode: 2,
      }
    }
    return { result: true }
  },
  async call({ id }) {
    const removed = await removeCronTask(id)
    return { data: { id, removed } }
  },
  mapToolResultToToolResultBlockParam(
    output,
    toolUseId,
  ): ToolResultBlockParam {
    return {
      tool_use_id: toolUseId,
      type: 'tool_result',
      content:
        output.removed === false
          ? `No scheduled job with id '${output.id}'.`
          : `Cancelled job ${output.id}.`,
    }
  },
  renderToolUseMessage: renderDeleteToolUseMessage,
  renderToolResultMessage: renderDeleteResultMessage,
})
