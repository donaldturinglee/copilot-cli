/**
 * `TaskStopTool` (`TaskStop`, alias `KillShell`):
 * Stops a running background task by `task_id` (or legacy `shell_id`) via `stopTask`.
 */

import type { ToolResultBlockParam } from '@anthropic-ai/sdk/resources/messages.mjs'
import { z } from 'zod/v4'
import { stopTask } from '../../tasks/stop_task.js'
import { buildTool, type Tool, type ToolDef } from '../../tool.js'
import { lazySchema } from '../../utilities/lazy_schema.js'
import { jsonStringify } from '../../utilities/slow_operations.js'
import { KILL_SHELL_TOOL_ALIAS, TASK_STOP_TOOL_NAME } from './constants.js'
import { DESCRIPTION } from './prompt.js'
import { renderToolResultMessage, renderToolUseMessage } from './ui.js'

const getInputSchema = lazySchema(() =>
  z.strictObject({
    task_id: z
      .string()
      .optional()
      .describe('The ID of the background task to stop'),
    shell_id: z.string().optional().describe('Deprecated: use task_id instead'),
  }),
)

const getOutputSchema = lazySchema(() =>
  z.object({
    message: z.string().describe('Status message about the operation'),
    task_id: z.string().describe('The ID of the task that was stopped'),
    task_type: z.string().describe('The type of the task that was stopped'),
    command: z
      .string()
      .optional()
      .describe('The command or description of the stopped task'),
  }),
)

export type TaskStopInput = z.infer<ReturnType<typeof getInputSchema>>
export type TaskStopOutput = z.infer<ReturnType<typeof getOutputSchema>>
export type Output = TaskStopOutput

const taskStopToolDef: ToolDef<TaskStopInput, TaskStopOutput> = {
  name: TASK_STOP_TOOL_NAME,
  searchHint: 'kill a running background task',
  aliases: [KILL_SHELL_TOOL_ALIAS],
  maxResultSizeChars: 100_000,
  shouldDefer: true,

  userFacingName: () => 'Stop Task',

  get inputSchema() {
    return getInputSchema()
  },

  get outputSchema() {
    return getOutputSchema()
  },

  isConcurrencySafe() {
    return true
  },

  toAutoClassifierInput(input) {
    return input.task_id ?? input.shell_id ?? ''
  },

  async validateInput({ task_id, shell_id }, context) {
    const id = task_id ?? shell_id
    if (!id) {
      return {
        result: false,
        message: 'Missing required parameter: task_id',
        errorCode: 1,
      }
    }

    const appState = context.getAppState?.()
    const task = appState?.tasks?.[id]
    if (!task) {
      return {
        result: false,
        message: `No task found with ID: ${id}`,
        errorCode: 1,
      }
    }

    if (task.status !== 'running' && task.status !== 'pending') {
      return {
        result: false,
        message: `Task ${id} is not running (status: ${task.status})`,
        errorCode: 3,
      }
    }

    return { result: true }
  },

  async description() {
    return 'Stop a running background task by ID'
  },

  async prompt() {
    return DESCRIPTION
  },

  mapToolResultToToolResultBlockParam(
    output,
    toolUseID,
  ): ToolResultBlockParam {
    return {
      tool_use_id: toolUseID,
      type: 'tool_result',
      content: jsonStringify(output),
    }
  },

  renderToolUseMessage,
  renderToolResultMessage,

  async call({ task_id, shell_id }, context) {
    const id = task_id ?? shell_id
    if (!id) {
      throw new Error('Missing required parameter: task_id')
    }
    if (!context.getAppState || !context.setAppState) {
      throw new Error(`No task found with ID: ${id}`)
    }

    const result = await stopTask(id, context.getAppState, context.setAppState)

    return {
      data: {
        message: `Successfully stopped task: ${result.taskId} (${result.command})`,
        task_id: result.taskId,
        task_type: result.taskType,
        command: result.command,
      },
    }
  },
}

export const TaskStopTool: Tool<TaskStopInput, TaskStopOutput> =
  buildTool(taskStopToolDef)
