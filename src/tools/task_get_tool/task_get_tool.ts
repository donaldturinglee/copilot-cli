/**
 * `TaskGetTool` (`TaskGet`):
 * Reads full details (subject, description, status, owner, blocks, blockedBy)
 * for a task item on the shared task board.
 */

import type { ToolResultBlockParam } from '@anthropic-ai/sdk/resources/messages.mjs'
import { z } from 'zod/v4'
import { DEFAULT_MAX_RESULT_SIZE_CHARS } from '../../constants/tool_limits.js'
import { buildTool, type ToolUseContext } from '../../tool.js'
import { lazySchema } from '../../utilities/lazy_schema.js'
import {
  getTaskItem,
  isTodoV2Enabled,
  TaskStatusSchema,
} from '../../utilities/tasks.js'
import { resolveEffectiveTaskListId } from '../task_create_tool/task_create_tool.js'
import { TASK_GET_TOOL_NAME } from './constants.js'
import { getTaskGetPrompt, TASK_GET_TOOL_DESCRIPTION } from './prompt.js'

const inputSchema = lazySchema(() =>
  z.strictObject({
    taskId: z.string().describe('The ID of the task to retrieve'),
  }),
)

const outputSchema = lazySchema(() =>
  z.object({
    task: z
      .object({
        id: z.string(),
        subject: z.string(),
        description: z.string(),
        status: TaskStatusSchema(),
        owner: z.string().optional(),
        blocks: z.array(z.string()),
        blockedBy: z.array(z.string()),
      })
      .nullable(),
  }),
)

export type TaskGetInput = z.infer<ReturnType<typeof inputSchema>>
export type TaskGetOutput = z.infer<ReturnType<typeof outputSchema>>

export const TaskGetTool = buildTool<TaskGetInput, TaskGetOutput>({
  name: TASK_GET_TOOL_NAME,
  searchHint: 'read a task by ID from the shared task board',
  maxResultSizeChars: DEFAULT_MAX_RESULT_SIZE_CHARS,

  get inputSchema() {
    return inputSchema()
  },
  get outputSchema() {
    return outputSchema()
  },

  isEnabled() {
    return isTodoV2Enabled()
  },

  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  isDestructive: () => false,

  userFacingName() {
    return 'TaskGet'
  },

  async description() {
    return TASK_GET_TOOL_DESCRIPTION
  },

  async prompt() {
    return getTaskGetPrompt()
  },

  async checkPermissions(input) {
    return {
      behavior: 'allow',
      updatedInput: input,
    }
  },

  renderToolUseMessage() {
    return null
  },

  renderToolResultMessage() {
    return null
  },

  mapToolResultToToolResultBlockParam(
    content: TaskGetOutput,
    toolUseID: string,
  ): ToolResultBlockParam {
    const { task } = content
    if (!task) {
      return {
        tool_use_id: toolUseID,
        type: 'tool_result',
        content: 'Task not found',
      }
    }

    const lines = [
      `Task #${task.id}: ${task.subject}`,
      `Status: ${task.status}`,
    ]
    if (task.owner) {
      lines.push(`Owner: ${task.owner}`)
    }
    lines.push(`Description: ${task.description}`)
    if (task.blockedBy.length > 0) {
      lines.push(
        `Blocked by: ${task.blockedBy.map(id => `#${id}`).join(', ')}`,
      )
    }
    if (task.blocks.length > 0) {
      lines.push(`Blocks: ${task.blocks.map(id => `#${id}`).join(', ')}`)
    }

    return {
      tool_use_id: toolUseID,
      type: 'tool_result',
      content: lines.join('\n'),
    }
  },

  async call(input: TaskGetInput, context: ToolUseContext) {
    const taskListId = resolveEffectiveTaskListId(context)
    const item = await getTaskItem(taskListId, input.taskId)

    if (!item) {
      return {
        data: {
          task: null,
        },
      }
    }

    return {
      data: {
        task: {
          id: item.id,
          subject: item.subject,
          description: item.description,
          status: item.status,
          owner: item.owner,
          blocks: item.blocks,
          blockedBy: item.blockedBy,
        },
      },
    }
  },
})
