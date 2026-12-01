/**
 * `TaskUpdateTool` (`TaskUpdate`):
 * Lockfile-protected updates to task items (`status`, `owner`, `subject`,
 * `description`, `activeForm`, `metadata`, bidirectional `addBlocks` / `addBlockedBy`,
 * `deleted` removal), firing `TaskCompleted` hooks and mailbox assignment notifications.
 */

import type { ToolResultBlockParam } from '@anthropic-ai/sdk/resources/messages.mjs'
import { z } from 'zod/v4'
import { DEFAULT_MAX_RESULT_SIZE_CHARS } from '../../constants/tool_limits.js'
import { buildTool, type ToolUseContext } from '../../tool.js'
import { isAgentSwarmsEnabled } from '../../utilities/agent_swarms_enabled.js'
import { lazySchema } from '../../utilities/lazy_schema.js'
import { jsonStringify } from '../../utilities/slow_operations.js'
import { TEAM_LEAD_NAME } from '../../utilities/swarm/constants.js'
import { getAppStateTeamContext } from '../../utilities/swarm/team_helpers.js'
import {
  deleteTaskItem,
  getTaskItem,
  isTodoV2Enabled,
  TaskStatusSchema,
  type UpdateTaskItemInput,
  updateTaskItem,
} from '../../utilities/tasks.js'
import {
  getAgentName,
  getTeammateColor,
  getTeamName,
} from '../../utilities/teammate.js'
import { getTeammateContext } from '../../utilities/teammate_context.js'
import { writeToMailbox } from '../../utilities/teammate_mailbox.js'
import { resolveEffectiveTaskListId } from '../task_create_tool/task_create_tool.js'
import { TASK_UPDATE_TOOL_NAME } from './constants.js'
import {
  getTaskUpdatePrompt,
  TASK_UPDATE_TOOL_DESCRIPTION,
} from './prompt.js'

const TaskUpdateStatusSchema = lazySchema(() =>
  TaskStatusSchema().or(z.literal('deleted')),
)

const inputSchema = lazySchema(() =>
  z.strictObject({
    taskId: z.string().describe('The ID of the task to update'),
    subject: z.string().optional().describe('New subject for the task'),
    description: z
      .string()
      .optional()
      .describe('New description for the task'),
    activeForm: z
      .string()
      .optional()
      .describe('Present continuous form shown in spinner when in_progress'),
    status: TaskUpdateStatusSchema()
      .optional()
      .describe('New status for the task (or "deleted" to remove it)'),
    addBlocks: z
      .array(z.string())
      .optional()
      .describe('Task IDs that this task blocks'),
    addBlockedBy: z
      .array(z.string())
      .optional()
      .describe('Task IDs that block this task'),
    owner: z
      .string()
      .nullable()
      .optional()
      .describe('New owner for the task (pass null to unassign)'),
    metadata: z
      .record(z.string(), z.unknown())
      .optional()
      .describe(
        'Metadata keys to merge into the task. Set a key to null to delete it.',
      ),
  }),
)

const outputSchema = lazySchema(() =>
  z.object({
    success: z.boolean(),
    taskId: z.string(),
    updatedFields: z.array(z.string()),
    error: z.string().optional(),
    statusChange: z
      .object({
        from: z.string(),
        to: z.string(),
      })
      .optional(),
  }),
)

export type TaskUpdateInput = z.infer<ReturnType<typeof inputSchema>>
export type TaskUpdateOutput = z.infer<ReturnType<typeof outputSchema>>

export const TaskUpdateTool = buildTool<TaskUpdateInput, TaskUpdateOutput>({
  name: TASK_UPDATE_TOOL_NAME,
  searchHint:
    'update task status, owner, description, or dependencies on the shared task board',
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
  isDestructive: input => input.status === 'deleted',

  userFacingName() {
    return 'TaskUpdate'
  },

  async description() {
    return TASK_UPDATE_TOOL_DESCRIPTION
  },

  async prompt() {
    return getTaskUpdatePrompt()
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
    content: TaskUpdateOutput,
    toolUseID: string,
  ): ToolResultBlockParam {
    if (!content.success) {
      return {
        tool_use_id: toolUseID,
        type: 'tool_result',
        content: content.error ?? `Failed to update task #${content.taskId}`,
      }
    }

    const fieldsDesc =
      content.updatedFields.length > 0
        ? content.updatedFields.join(', ')
        : 'no changes'
    return {
      tool_use_id: toolUseID,
      type: 'tool_result',
      content: `Updated task #${content.taskId} ${fieldsDesc}`,
    }
  },

  async call(input: TaskUpdateInput, context: ToolUseContext) {
    const taskListId = resolveEffectiveTaskListId(context)
    const existing = await getTaskItem(taskListId, input.taskId)

    if (!existing) {
      return {
        data: {
          success: false,
          taskId: input.taskId,
          updatedFields: [],
          error: 'Task not found',
        },
      }
    }

    if (input.status === 'deleted') {
      const deleted = await deleteTaskItem(taskListId, input.taskId)
      return {
        data: {
          success: deleted,
          taskId: input.taskId,
          updatedFields: deleted ? ['deleted'] : [],
          error: deleted ? undefined : 'Failed to delete task',
          statusChange: deleted
            ? { from: existing.status, to: 'deleted' }
            : undefined,
        },
      }
    }

    const updatedFields: string[] = []
    const updates: UpdateTaskItemInput = {}

    if (input.subject !== undefined && input.subject !== existing.subject) {
      updates.subject = input.subject
      updatedFields.push('subject')
    }
    if (
      input.description !== undefined &&
      input.description !== existing.description
    ) {
      updates.description = input.description
      updatedFields.push('description')
    }
    if (
      input.activeForm !== undefined &&
      input.activeForm !== existing.activeForm
    ) {
      updates.activeForm = input.activeForm
      updatedFields.push('activeForm')
    }
    if (input.owner !== undefined && input.owner !== (existing.owner ?? null)) {
      updates.owner = input.owner
      updatedFields.push('owner')
    }
    if (input.metadata !== undefined) {
      updates.metadata = input.metadata
      updatedFields.push('metadata')
    }
    if (input.addBlocks && input.addBlocks.length > 0) {
      updates.addBlocks = input.addBlocks
      updatedFields.push('blocks')
    }
    if (input.addBlockedBy && input.addBlockedBy.length > 0) {
      updates.addBlockedBy = input.addBlockedBy
      updatedFields.push('blockedBy')
    }

    // Auto-assign owner when an unowned task is moved to in_progress by a teammate
    const tmCtx = getTeammateContext()
    const currentAgentName = tmCtx?.agentName ?? getAgentName()
    if (
      input.status === 'in_progress' &&
      input.owner === undefined &&
      !existing.owner &&
      currentAgentName &&
      isAgentSwarmsEnabled()
    ) {
      updates.owner = currentAgentName
      updatedFields.push('owner')
    }

    let statusChange: { from: string; to: string } | undefined
    if (input.status !== undefined && input.status !== existing.status) {
      updates.status = input.status
      updatedFields.push('status')
      statusChange = {
        from: existing.status,
        to: input.status,
      }
    }

    const activeTeam =
      tmCtx?.teamName ??
      getTeamName() ??
      getAppStateTeamContext(context.getAppState?.())?.teamName

    await updateTaskItem(taskListId, input.taskId, updates, {
      runHooks: true,
      teammateName: currentAgentName,
      teamName: activeTeam,
      permissionMode: context.permissionMode,
      toolUseContext: context,
    })

    // Send mailbox notification when assigning a task to another teammate on an active team
    if (
      activeTeam &&
      typeof input.owner === 'string' &&
      input.owner.length > 0 &&
      input.owner !== existing.owner &&
      isAgentSwarmsEnabled()
    ) {
      const sender = currentAgentName ?? TEAM_LEAD_NAME
      if (sender !== input.owner) {
        const assignmentPayload = jsonStringify({
          type: 'task_assignment',
          taskId: input.taskId,
          subject: input.subject ?? existing.subject,
          description: input.description ?? existing.description,
          assignedBy: sender,
          timestamp: new Date().toISOString(),
        })
        await writeToMailbox(
          input.owner,
          {
            from: sender,
            text: assignmentPayload,
            timestamp: new Date().toISOString(),
            color: tmCtx?.color ?? getTeammateColor(),
          },
          activeTeam,
        )
      }
    }

    return {
      data: {
        success: true,
        taskId: input.taskId,
        updatedFields,
        statusChange,
      },
    }
  },
})
