/**
 * `TaskCreateTool` (`TaskCreate`):
 * Creates a lockfile-protected task item on the shared task board with monotonic
 * `.highwatermark` ID allocation and `TaskCreated` hook execution.
 */

import type { ToolResultBlockParam } from '@anthropic-ai/sdk/resources/messages.mjs'
import { z } from 'zod/v4'
import { DEFAULT_MAX_RESULT_SIZE_CHARS } from '../../constants/tool_limits.js'
import { buildTool, type ToolUseContext } from '../../tool.js'
import { lazySchema } from '../../utilities/lazy_schema.js'
import { getAppStateTeamContext } from '../../utilities/swarm/team_helpers.js'
import {
  createTaskItem,
  getTaskListId,
  isTodoV2Enabled,
} from '../../utilities/tasks.js'
import { getTeammateContext } from '../../utilities/teammate_context.js'
import { TASK_CREATE_TOOL_NAME } from './constants.js'
import {
  getTaskCreatePrompt,
  TASK_CREATE_TOOL_DESCRIPTION,
} from './prompt.js'

const inputSchema = lazySchema(() =>
  z.strictObject({
    subject: z
      .string()
      .min(1)
      .describe('A brief imperative title for the task'),
    description: z
      .string()
      .describe('A detailed description of what needs to be done'),
    activeForm: z
      .string()
      .optional()
      .describe(
        'Present continuous form shown in spinner when in_progress (e.g., "Running tests")',
      ),
    metadata: z
      .record(z.string(), z.unknown())
      .optional()
      .describe('Arbitrary metadata to attach to the task'),
  }),
)

const outputSchema = lazySchema(() =>
  z.object({
    task: z.object({
      id: z.string(),
      subject: z.string(),
    }),
  }),
)

export type TaskCreateInput = z.infer<ReturnType<typeof inputSchema>>
export type TaskCreateOutput = z.infer<ReturnType<typeof outputSchema>>

export function resolveEffectiveTaskListId(context: ToolUseContext): string {
  if (process.env.CLAUDE_CODE_TASK_LIST_ID) {
    return process.env.CLAUDE_CODE_TASK_LIST_ID
  }
  const tmCtx = getTeammateContext()
  if (tmCtx?.teamName) {
    return tmCtx.teamName
  }
  const appTeam = getAppStateTeamContext(context.getAppState?.())
  if (appTeam?.teamName) {
    return appTeam.teamName
  }
  return getTaskListId()
}

export const TaskCreateTool = buildTool<TaskCreateInput, TaskCreateOutput>({
  name: TASK_CREATE_TOOL_NAME,
  searchHint: 'create a task in the shared task board',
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
  isReadOnly: () => false,
  isDestructive: () => false,

  userFacingName() {
    return 'TaskCreate'
  },

  async description() {
    return TASK_CREATE_TOOL_DESCRIPTION
  },

  async prompt() {
    return getTaskCreatePrompt()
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
    content: TaskCreateOutput,
    toolUseID: string,
  ): ToolResultBlockParam {
    return {
      tool_use_id: toolUseID,
      type: 'tool_result',
      content: `Task #${content.task.id} created successfully: ${content.task.subject}`,
    }
  },

  async call(input: TaskCreateInput, context: ToolUseContext) {
    const taskListId = resolveEffectiveTaskListId(context)
    const created = await createTaskItem(
      taskListId,
      {
        subject: input.subject,
        description: input.description,
        activeForm: input.activeForm,
        metadata: input.metadata,
      },
      {
        runHooks: true,
        permissionMode: context.permissionMode,
        toolUseContext: context,
      },
    )

    context.setAppState?.(prev => {
      if (prev.expandedView === 'tasks') {
        return prev
      }
      return {
        ...prev,
        expandedView: 'tasks',
      }
    })

    return {
      data: {
        task: {
          id: created.id,
          subject: created.subject,
        },
      },
    }
  },
})
