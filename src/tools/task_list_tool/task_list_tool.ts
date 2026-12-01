/**
 * `TaskListTool` (`TaskList`):
 * Lists all tasks in the shared task board, automatically filtering resolved
 * (`completed`) tasks out of each item's `blockedBy` list.
 */

import type { ToolResultBlockParam } from '@anthropic-ai/sdk/resources/messages.mjs'
import { z } from 'zod/v4'
import { DEFAULT_MAX_RESULT_SIZE_CHARS } from '../../constants/tool_limits.js'
import { buildTool, type ToolUseContext } from '../../tool.js'
import { lazySchema } from '../../utilities/lazy_schema.js'
import {
  isTodoV2Enabled,
  listTaskItems,
  TaskStatusSchema,
} from '../../utilities/tasks.js'
import { resolveEffectiveTaskListId } from '../task_create_tool/task_create_tool.js'
import { TASK_LIST_TOOL_NAME } from './constants.js'
import { getTaskListPrompt, TASK_LIST_TOOL_DESCRIPTION } from './prompt.js'

const inputSchema = lazySchema(() => z.strictObject({}))

const outputSchema = lazySchema(() =>
  z.object({
    tasks: z.array(
      z.object({
        id: z.string(),
        subject: z.string(),
        status: TaskStatusSchema(),
        owner: z.string().optional(),
        blockedBy: z.array(z.string()),
      }),
    ),
  }),
)

export type TaskListInput = z.infer<ReturnType<typeof inputSchema>>
export type TaskListOutput = z.infer<ReturnType<typeof outputSchema>>

export const TaskListTool = buildTool<TaskListInput, TaskListOutput>({
  name: TASK_LIST_TOOL_NAME,
  searchHint: 'list all tasks on the shared task board',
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
    return 'TaskList'
  },

  async description() {
    return TASK_LIST_TOOL_DESCRIPTION
  },

  async prompt() {
    return getTaskListPrompt()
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
    content: TaskListOutput,
    toolUseID: string,
  ): ToolResultBlockParam {
    if (content.tasks.length === 0) {
      return {
        tool_use_id: toolUseID,
        type: 'tool_result',
        content: 'No tasks found',
      }
    }

    const lines = content.tasks.map(task => {
      const ownerPart = task.owner ? ` (${task.owner})` : ''
      const blockedPart =
        task.blockedBy.length > 0
          ? ` [blocked by ${task.blockedBy.map(id => `#${id}`).join(', ')}]`
          : ''
      return `#${task.id} [${task.status}] ${task.subject}${ownerPart}${blockedPart}`
    })

    return {
      tool_use_id: toolUseID,
      type: 'tool_result',
      content: lines.join('\n'),
    }
  },

  async call(_input: TaskListInput, context: ToolUseContext) {
    const taskListId = resolveEffectiveTaskListId(context)
    const rawTasks = await listTaskItems(taskListId)
    const completedIds = new Set(
      rawTasks.filter(t => t.status === 'completed').map(t => t.id),
    )

    const tasks = rawTasks
      .filter(t => !t.metadata?._internal)
      .map(t => ({
        id: t.id,
        subject: t.subject,
        status: t.status,
        owner: t.owner,
        blockedBy: t.blockedBy.filter(id => !completedIds.has(id)),
      }))

    return {
      data: {
        tasks,
      },
    }
  },
})
