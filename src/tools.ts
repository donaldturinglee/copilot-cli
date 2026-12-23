/**
 * Built-in tool registry, preset parsing, deny-rule filtering, and
 * cache-stable `assembleToolPool()` assembly.
 *
 * Prompt-Cache Invariant:
 * Built-in tools and MCP tools are sorted **separately** so adding or removing
 * MCP tools never shifts the ordering of the built-in tool prefix.
 */

import { getSessionId } from './bootstrap/state.js'
import {
  BASH_TOOL_NAME,
  FILE_EDIT_TOOL_NAME,
  FILE_READ_TOOL_NAME,
} from './constants/tools.js'
import { createCanUseTool } from './hooks/tool_permission/use_can_use_tool.js'
import {
  isLocalAgentTask,
  queuePendingMessage,
} from './tasks/local_agent_task/local_agent_task.js'
import { type AnyTool, asAnyTool, toolMatchesName, type Tools } from './tool.js'
import { AGENT_COLORS } from './tools/agent_tool/agent_color_manager.js'
import { AgentTool } from './tools/agent_tool/agent_tool.js'
import {
  registerTeammateSpawner,
  resumeAgentBackground,
} from './tools/agent_tool/resume_agent.js'
import { AskUserQuestionTool } from './tools/ask_user_question_tool/ask_user_question_tool.js'
import { BashTool } from './tools/bash_tool/bash_tool.js'
import { BriefTool } from './tools/brief_tool/brief_tool.js'
import { ConfigTool } from './tools/config_tool/config_tool.js'
import { EnterPlanModeTool } from './tools/enter_plan_mode_tool/enter_plan_mode_tool.js'
import { EnterWorktreeTool } from './tools/enter_worktree_tool/enter_worktree_tool.js'
import { ExitPlanModeV2Tool } from './tools/exit_plan_mode_tool/exit_plan_mode_v2_tool.js'
import { ExitWorktreeTool } from './tools/exit_worktree_tool/exit_worktree_tool.js'
import { FileEditTool } from './tools/file_edit_tool/file_edit_tool.js'
import { FileReadTool } from './tools/file_read_tool/file_read_tool.js'
import { FileWriteTool } from './tools/file_write_tool/file_write_tool.js'
import { GlobTool } from './tools/glob_tool/glob_tool.js'
import { GrepTool } from './tools/grep_tool/grep_tool.js'
import { ListMcpResourcesTool } from './tools/list_mcp_resources_tool/list_mcp_resources_tool.js'
import { LSPTool } from './tools/lsp_tool/lsp_tool.js'
import { NotebookEditTool } from './tools/notebook_edit_tool/notebook_edit_tool.js'
import { PowerShellTool } from './tools/power_shell_tool/power_shell_tool.js'
import { ReadMcpResourceTool } from './tools/read_mcp_resource_tool/read_mcp_resource_tool.js'
import { RemoteTriggerTool } from './tools/remote_trigger_tool/remote_trigger_tool.js'
import { CronCreateTool } from './tools/schedule_cron_tool/cron_create_tool.js'
import { CronDeleteTool } from './tools/schedule_cron_tool/cron_delete_tool.js'
import { CronListTool } from './tools/schedule_cron_tool/cron_list_tool.js'
import {
  isReplModeEnabled,
  REPL_ONLY_TOOLS,
  REPL_TOOL_NAME,
} from './tools/repl_tool/constants.js'
import { REPLTool } from './tools/repl_tool/repl_tool.js'
import {
  registerAgentMessageResumer,
  SendMessageTool,
} from './tools/send_message_tool/send_message_tool.js'
import { SkillTool } from './tools/skill_tool/skill_tool.js'
import { SleepTool } from './tools/sleep_tool/sleep_tool.js'
import { TaskCreateTool } from './tools/task_create_tool/task_create_tool.js'
import { TaskGetTool } from './tools/task_get_tool/task_get_tool.js'
import { TaskListTool } from './tools/task_list_tool/task_list_tool.js'
import { TaskOutputTool } from './tools/task_output_tool/task_output_tool.js'
import { TaskStopTool } from './tools/task_stop_tool/task_stop_tool.js'
import { TaskUpdateTool } from './tools/task_update_tool/task_update_tool.js'
import { TeamCreateTool } from './tools/team_create_tool/team_create_tool.js'
import { TeamDeleteTool } from './tools/team_delete_tool/team_delete_tool.js'
import { TestingPermissionTool } from './tools/testing/testing_permission_tool.js'
import { TodoWriteTool } from './tools/todo_write_tool/todo_write_tool.js'
import { ToolSearchTool } from './tools/tool_search_tool/tool_search_tool.js'
import { WebFetchTool } from './tools/web_fetch_tool/web_fetch_tool.js'
import { WebSearchTool } from './tools/web_search_tool/web_search_tool.js'
import type { ToolPermissionContext } from './types/permissions.js'
import type { DeepImmutable } from './types/utils.js'
import { getCwd } from './utilities/cwd.js'
import { isEnvTruthy } from './utilities/env_utils.js'
import { getTeammateExecutor } from './utilities/swarm/backends/registry.js'
import { readTeamFile } from './utilities/swarm/team_helpers.js'
import {
  filterToolsByPermissionDenyRules,
  mergeAndFilterTools,
  sortAndDeduplicateToolPool,
} from './utilities/tool_pool.js'

// Wire cross-module Phase 9.2 <-> Phase 9.3 bridges once at registry load time
registerTeammateSpawner(async (params, context) => {
  const executor = await getTeammateExecutor(context)
  const existingCount = readTeamFile(params.team_name)?.members.length ?? 0
  const color = AGENT_COLORS[existingCount % AGENT_COLORS.length]!
  const result = await executor.spawn({
    name: params.name,
    teamName: params.team_name,
    color,
    planModeRequired: Boolean(params.plan_mode_required),
    prompt: params.prompt,
    cwd: getCwd(),
    model: params.model,
    parentSessionId: getSessionId(),
    allowPermissionPrompts: true,
  })
  if (!result.success) {
    throw new Error(result.error ?? `Failed to spawn teammate ${params.name}`)
  }
  return {
    data: {
      teammate_id: result.agentId,
      agent_id: result.agentId,
      agent_type: params.agent_type,
      model: params.model,
      name: params.name,
      color,
      tmux_session_name: '',
      tmux_window_name: '',
      tmux_pane_id: result.paneId ?? '',
      team_name: params.team_name,
      is_splitpane: executor.type !== 'in-process',
      plan_mode_required: params.plan_mode_required,
    },
  }
})

registerAgentMessageResumer(async ({ agentId, message, context }) => {
  const appState = context.getAppState?.()
  const resolvedId =
    appState?.agentNameRegistry.get(agentId) !== undefined
      ? String(appState.agentNameRegistry.get(agentId))
      : agentId
  const existingTask = appState?.tasks[resolvedId]
  if (
    existingTask &&
    isLocalAgentTask(existingTask) &&
    existingTask.status === 'running' &&
    context.setAppState
  ) {
    queuePendingMessage(resolvedId, message, context.setAppState)
    return {
      resumed: true,
      agentId: resolvedId,
      status: 'queued',
      message: `Queued follow-up message for running agent ${resolvedId}.`,
    }
  }
  try {
    const canUseTool = createCanUseTool()
    const resumed = await resumeAgentBackground({
      agentId: resolvedId,
      prompt: message,
      toolUseContext: context,
      canUseTool,
    })
    return {
      resumed: true,
      agentId: resumed.agentId,
      status: 'resumed',
      message: `Resumed agent ${resumed.agentId} in background.`,
    }
  } catch {
    return null
  }
})

export { REPL_ONLY_TOOLS }

export const TOOL_PRESETS = ['default'] as const
export type ToolPresetName = (typeof TOOL_PRESETS)[number]

const SIMPLE_MODE_TOOL_NAMES = new Set<string>([
  BASH_TOOL_NAME,
  FILE_READ_TOOL_NAME,
  FILE_EDIT_TOOL_NAME,
])

const DEFAULT_BUILT_IN_TOOLS: AnyTool[] = [
  asAnyTool(FileReadTool),
  asAnyTool(FileEditTool),
  asAnyTool(FileWriteTool),
  asAnyTool(NotebookEditTool),
  asAnyTool(GlobTool),
  asAnyTool(GrepTool),
  asAnyTool(BashTool),
  asAnyTool(PowerShellTool),
  asAnyTool(AgentTool),
  asAnyTool(TaskOutputTool),
  asAnyTool(TaskStopTool),
  asAnyTool(TeamCreateTool),
  asAnyTool(TeamDeleteTool),
  asAnyTool(SendMessageTool),
  asAnyTool(TaskCreateTool),
  asAnyTool(TaskGetTool),
  asAnyTool(TaskListTool),
  asAnyTool(TaskUpdateTool),
  asAnyTool(CronCreateTool),
  asAnyTool(CronDeleteTool),
  asAnyTool(CronListTool),
  asAnyTool(RemoteTriggerTool),
  asAnyTool(ToolSearchTool),
  asAnyTool(WebFetchTool),
  asAnyTool(WebSearchTool),
  asAnyTool(EnterPlanModeTool),
  asAnyTool(ExitPlanModeV2Tool),
  asAnyTool(EnterWorktreeTool),
  asAnyTool(ExitWorktreeTool),
  asAnyTool(AskUserQuestionTool),
  asAnyTool(TodoWriteTool),
  asAnyTool(BriefTool),
  asAnyTool(ConfigTool),
  asAnyTool(SkillTool),
  asAnyTool(LSPTool),
  asAnyTool(ListMcpResourcesTool),
  asAnyTool(ReadMcpResourceTool),
  asAnyTool(REPLTool),
  asAnyTool(SleepTool),
  asAnyTool(TestingPermissionTool),
]

let builtInToolsOverride: AnyTool[] | null = null

/**
 * Overrides the built-in tool registry (pass `null` to restore defaults).
 */
export function registerBuiltInTools(tools: Tools | null): void {
  builtInToolsOverride = tools ? [...tools] : null
}

/**
 * Parses a `--tools` preset token (`'default'`) or returns `null` if it is a
 * literal tool name rather than a named preset.
 */
export function parseToolPreset(token: string): ToolPresetName | null {
  const normalized = token.trim().toLowerCase()
  if ((TOOL_PRESETS as readonly string[]).includes(normalized)) {
    return normalized as ToolPresetName
  }
  return null
}

/**
 * Returns all built-in tools regardless of `isEnabled()` status.
 */
export function getAllBaseTools(): AnyTool[] {
  return [...(builtInToolsOverride ?? DEFAULT_BUILT_IN_TOOLS)]
}

/**
 * Returns the default preset tool list.
 */
export function getToolsForDefaultPreset(): AnyTool[] {
  return getAllBaseTools()
}

/**
 * Filters out any tool matched by a blanket deny rule in `permissionContext`.
 */
export function filterToolsByDenyRules(
  tools: Tools,
  permissionContext: DeepImmutable<ToolPermissionContext>,
): AnyTool[] {
  return filterToolsByPermissionDenyRules(tools, permissionContext)
}

/**
 * Returns the enabled built-in tools filtered by `COPILOT_CLI_SIMPLE` mode,
 * `tool.isEnabled()`, optional `--tools` allowlist, and `permissionContext`
 * deny rules.
 */
export function getTools(
  permissionContext: DeepImmutable<ToolPermissionContext>,
  options?: {
    allowedToolNames?: readonly string[]
    baseTools?: Tools
  },
): AnyTool[] {
  let pool = options?.baseTools ? [...options.baseTools] : getAllBaseTools()

  if (isEnvTruthy(process.env.COPILOT_CLI_SIMPLE)) {
    pool = pool.filter(tool => SIMPLE_MODE_TOOL_NAMES.has(tool.name))
  }

  if (options?.allowedToolNames !== undefined) {
    const requested = options.allowedToolNames.filter(s => s.trim().length > 0)
    if (requested.length === 0) {
      return []
    }
    const includesDefault = requested.some(t => parseToolPreset(t) === 'default')
    if (!includesDefault) {
      pool = pool.filter(tool =>
        requested.some(name => toolMatchesName(tool, name)),
      )
    }
  }

  const enabled = pool.filter(tool => tool.isEnabled())
  const filtered = filterToolsByDenyRules(enabled, permissionContext)
  if (
    isReplModeEnabled() &&
    !isEnvTruthy(process.env.COPILOT_CLI_SIMPLE) &&
    filtered.some(tool => toolMatchesName(tool, REPL_TOOL_NAME))
  ) {
    return filtered.filter(tool => !REPL_ONLY_TOOLS.has(tool.name))
  }
  return filtered
}

/**
 * Assembles the final model-facing tool pool by combining built-in tools and
 * MCP tools while preserving prompt-cache prefix stability:
 * 1. Filters both partitions through `permissionContext` deny rules.
 * 2. Sorts built-in tools alphabetically in their own partition.
 * 3. Sorts MCP tools alphabetically in a separate trailing partition.
 * 4. Deduplicates by `name` so built-in tools take precedence over MCP collisions.
 */
export function assembleToolPool(
  permissionContext: DeepImmutable<ToolPermissionContext>,
  mcpTools: Tools = [],
  options?: {
    allowedToolNames?: readonly string[]
    baseTools?: Tools
    isCoordinatorMode?: boolean
  },
): AnyTool[] {
  const builtIn = getTools(permissionContext, {
    allowedToolNames: options?.allowedToolNames,
    baseTools: options?.baseTools,
  })
  return mergeAndFilterTools(builtIn, mcpTools, permissionContext, {
    isCoordinatorMode: options?.isCoordinatorMode,
  })
}

/**
 * Merges an already-filtered built-in tool list with MCP tools using separate
 * partition sorting and deduplication.
 */
export function getMergedTools(builtInTools: Tools, mcpTools: Tools): AnyTool[] {
  return sortAndDeduplicateToolPool(builtInTools, mcpTools)
}
