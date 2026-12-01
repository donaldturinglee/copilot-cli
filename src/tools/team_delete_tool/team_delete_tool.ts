/**
 * `TeamDeleteTool` (`TeamDelete`):
 * Verifies no active non-lead teammates remain, removes `~/.copilot/teams/<team>/`
 * and `~/.copilot/tasks/<team>/`, resets color assignments, and clears `AppState.teamContext`.
 */

import type { ToolResultBlockParam } from '@anthropic-ai/sdk/resources/messages.mjs'
import { z } from 'zod/v4'
import { DEFAULT_MAX_RESULT_SIZE_CHARS } from '../../constants/tool_limits.js'
import { getAllInProcessTeammateTasks } from '../../tasks/in_process_teammate_task/in_process_teammate_task.js'
import { buildTool, type ToolUseContext } from '../../tool.js'
import { isAgentSwarmsEnabled } from '../../utilities/agent_swarms_enabled.js'
import { lazySchema } from '../../utilities/lazy_schema.js'
import { jsonStringify } from '../../utilities/slow_operations.js'
import { TEAM_LEAD_NAME } from '../../utilities/swarm/constants.js'
import {
  type CleanupOutput,
  cleanupTeamDirectories,
  getAppStateTeamContext,
  readTeamFileAsync,
  sanitizeName,
  unregisterTeamForSessionCleanup,
} from '../../utilities/swarm/team_helpers.js'
import { clearTeammateColors } from '../../utilities/swarm/teammate_layout_manager.js'
import { clearLeaderTeamName, resetTaskList } from '../../utilities/tasks.js'
import { getTeamName } from '../../utilities/teammate.js'
import { TEAM_DELETE_TOOL_NAME } from './constants.js'
import {
  getTeamDeletePrompt,
  TEAM_DELETE_TOOL_DESCRIPTION,
} from './prompt.js'
import {
  renderTeamDeleteResultMessage,
  renderTeamDeleteUseMessage,
} from './ui.js'

const inputSchema = lazySchema(() =>
  z.strictObject({
    team_name: z
      .string()
      .optional()
      .describe(
        'Optional team name override when cleaning up outside an AppState teamContext.',
      ),
  }),
)

const outputSchema = lazySchema(() =>
  z.object({
    success: z.boolean(),
    message: z.string(),
    team_name: z.string().optional(),
  }),
)

export type TeamDeleteInput = z.infer<ReturnType<typeof inputSchema>>
export type TeamDeleteOutput = CleanupOutput

export const TeamDeleteTool = buildTool<TeamDeleteInput, TeamDeleteOutput>({
  name: TEAM_DELETE_TOOL_NAME,
  searchHint: 'delete an inactive swarm team and its shared task directory',
  maxResultSizeChars: DEFAULT_MAX_RESULT_SIZE_CHARS,
  shouldDefer: true,

  get inputSchema() {
    return inputSchema()
  },
  get outputSchema() {
    return outputSchema()
  },

  isEnabled() {
    return isAgentSwarmsEnabled()
  },

  isConcurrencySafe: () => false,
  isReadOnly: () => false,
  isDestructive: () => true,

  userFacingName() {
    return 'TeamDelete'
  },

  async description() {
    return TEAM_DELETE_TOOL_DESCRIPTION
  },

  async prompt() {
    return getTeamDeletePrompt()
  },

  async checkPermissions(input) {
    return {
      behavior: 'allow',
      updatedInput: input,
    }
  },

  renderToolUseMessage() {
    return renderTeamDeleteUseMessage()
  },

  renderToolResultMessage(output) {
    return renderTeamDeleteResultMessage(output)
  },

  mapToolResultToToolResultBlockParam(
    content: TeamDeleteOutput,
    toolUseID: string,
  ): ToolResultBlockParam {
    return {
      tool_use_id: toolUseID,
      type: 'tool_result',
      content: jsonStringify(content, null, 2),
    }
  },

  async call(input: TeamDeleteInput, context: ToolUseContext) {
    const appState = context.getAppState?.()
    const appTeamContext = getAppStateTeamContext(appState)
    const rawTeamName =
      input.team_name ?? appTeamContext?.teamName ?? getTeamName()

    if (!rawTeamName) {
      return {
        data: {
          success: false,
          message: 'No active team found to clean up.',
        },
      }
    }

    const sanitizedTeam = sanitizeName(rawTeamName)

    // Check running in-process teammate tasks in AppState
    const runningTaskNames = new Set<string>()
    if (appState?.tasks) {
      for (const task of getAllInProcessTeammateTasks(appState.tasks)) {
        if (
          task.status === 'running' &&
          sanitizeName(task.identity.teamName) === sanitizedTeam
        ) {
          runningTaskNames.add(task.identity.agentName)
        }
      }
    }

    // Check config.json for active non-lead members
    const teamFile = await readTeamFileAsync(sanitizedTeam)
    if (teamFile) {
      for (const member of teamFile.members) {
        if (member.name === TEAM_LEAD_NAME) {
          continue
        }
        if (member.backendType === 'in-process') {
          if (member.isActive === true) {
            runningTaskNames.add(member.name)
          }
        } else {
          // External pane member still registered in config.json
          if (member.isActive !== false) {
            runningTaskNames.add(member.name)
          }
        }
      }
    }

    if (runningTaskNames.size > 0) {
      const namesList = Array.from(runningTaskNames).join(', ')
      return {
        data: {
          success: false,
          message: `Cannot cleanup team "${sanitizedTeam}" with ${runningTaskNames.size} active member(s): ${namesList}. Use SendMessage with type: "shutdown_request" to gracefully terminate teammates first.`,
          team_name: sanitizedTeam,
        },
      }
    }

    await resetTaskList(sanitizedTeam)
    await cleanupTeamDirectories(sanitizedTeam)
    clearLeaderTeamName()
    clearTeammateColors()
    unregisterTeamForSessionCleanup(sanitizedTeam)

    context.setAppState?.(prev => {
      const prevTeam = getAppStateTeamContext(prev)
      if (prevTeam && sanitizeName(prevTeam.teamName) !== sanitizedTeam) {
        return prev
      }
      return {
        ...prev,
        teamContext: undefined,
      }
    })

    return {
      data: {
        success: true,
        message: `Cleaned up directories and worktrees for team "${sanitizedTeam}"`,
        team_name: sanitizedTeam,
      },
    }
  },
})
