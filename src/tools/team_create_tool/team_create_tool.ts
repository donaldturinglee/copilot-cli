/**
 * `TeamCreateTool` (`TeamCreate`):
 * Initializes `~/.copilot/teams/<teamName>/config.json`, ensures the matching
 * shared task board directory `~/.copilot/tasks/<teamName>/`, registers the
 * current session as `team-lead`, and stores `teamContext` in `AppState`.
 */

import type { ToolResultBlockParam } from '@anthropic-ai/sdk/resources/messages.mjs'
import { mkdir } from 'fs/promises'
import { z } from 'zod/v4'
import { getSessionId } from '../../bootstrap/state.js'
import { DEFAULT_MAX_RESULT_SIZE_CHARS } from '../../constants/tool_limits.js'
import { buildTool, type ToolUseContext } from '../../tool.js'
import { isAgentSwarmsEnabled } from '../../utilities/agent_swarms_enabled.js'
import { getCwd } from '../../utilities/cwd.js'
import { lazySchema } from '../../utilities/lazy_schema.js'
import {
  getRuntimeMainLoopModel,
  resolveProviderTierModel,
} from '../../utilities/model/model.js'
import { formatAgentId } from '../../utilities/peer_address.js'
import { jsonStringify } from '../../utilities/slow_operations.js'
import { TEAM_LEAD_NAME } from '../../utilities/swarm/constants.js'
import {
  getAppStateTeamContext,
  getTeamFilePath,
  readTeamFileAsync,
  registerTeamForSessionCleanup,
  sanitizeName,
  type SpawnTeamOutput,
  type TeamContext,
  type TeamFile,
  writeTeamFileAsync,
} from '../../utilities/swarm/team_helpers.js'
import {
  ensureTasksDir,
  getTasksDir,
  setLeaderTeamName,
} from '../../utilities/tasks.js'
import { TEAM_CREATE_TOOL_NAME } from './constants.js'
import {
   getTeamCreatePrompt,
  TEAM_CREATE_TOOL_DESCRIPTION,
} from './prompt.js'
import {
  renderTeamCreateResultMessage,
  renderTeamCreateUseMessage,
} from './ui.js'

const inputSchema = lazySchema(() =>
  z.strictObject({
    team_name: z
      .string()
      .min(1)
      .describe('Name for the new team to create.'),
    description: z
      .string()
      .optional()
      .describe('Team description/purpose.'),
    agent_type: z
      .string()
      .optional()
      .describe('Type/role of the team lead (e.g., "researcher", "test-runner").'),
  }),
)

const outputSchema = lazySchema(() =>
  z.object({
    team_name: z.string(),
    team_file_path: z.string(),
    lead_agent_id: z.string(),
  }),
)

export type TeamCreateInput = z.infer<ReturnType<typeof inputSchema>>
export type TeamCreateOutput = SpawnTeamOutput

export const TeamCreateTool = buildTool<TeamCreateInput, TeamCreateOutput>({
  name: TEAM_CREATE_TOOL_NAME,
  searchHint: 'create a multi-agent swarm team and shared task board',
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
  isDestructive: () => false,

  userFacingName() {
    return 'TeamCreate'
  },

  async description() {
    return TEAM_CREATE_TOOL_DESCRIPTION
  },

  async prompt() {
    return getTeamCreatePrompt()
  },

  async checkPermissions(input) {
    return {
      behavior: 'allow',
      updatedInput: input,
    }
  },

  renderToolUseMessage(input) {
    return renderTeamCreateUseMessage(input)
  },

  renderToolResultMessage(output) {
    return renderTeamCreateResultMessage(output)
  },

  mapToolResultToToolResultBlockParam(
    content: TeamCreateOutput,
    toolUseID: string,
  ): ToolResultBlockParam {
    return {
      tool_use_id: toolUseID,
      type: 'tool_result',
      content: jsonStringify(content, null, 2),
    }
  },

  async call(input: TeamCreateInput, context: ToolUseContext) {
    const rawName = input.team_name.trim()
    const sanitizedTeamName = sanitizeName(rawName).replace(/^-+|-+$/g, '')
    if (!sanitizedTeamName) {
      throw new Error(
        `Invalid team_name "${input.team_name}": must contain at least one alphanumeric character.`,
      )
    }

    const existingAppTeam = getAppStateTeamContext(context.getAppState?.())
    if (existingAppTeam && existingAppTeam.teamName !== sanitizedTeamName) {
      const stillExists = await readTeamFileAsync(existingAppTeam.teamName)
      if (stillExists) {
        throw new Error(
          `Already leading team "${existingAppTeam.teamName}". A leader can only manage one active team at a time; run TeamDelete first.`,
        )
      }
    }

    const leadAgentId = formatAgentId(TEAM_LEAD_NAME, sanitizedTeamName)
    const leadSessionId = getSessionId()
    const teamFilePath = getTeamFilePath(sanitizedTeamName)
    const now = Date.now()
    const cwd = getCwd()

    let model: string | undefined
    try {
      model =
        context.options?.mainLoopModel ??
        getRuntimeMainLoopModel({
          permissionMode: context.permissionMode ?? 'default',
          mainLoopModel: resolveProviderTierModel('balanced'),
        })
    } catch {
      model = context.options?.mainLoopModel
    }

    const teamFile: TeamFile = {
      name: sanitizedTeamName,
      description: input.description,
      createdAt: now,
      leadAgentId,
      leadSessionId,
      members: [
        {
          agentId: leadAgentId,
          name: TEAM_LEAD_NAME,
          agentType: input.agent_type ?? TEAM_LEAD_NAME,
          model,
          joinedAt: now,
          tmuxPaneId: '',
          cwd,
          sessionId: leadSessionId,
          subscriptions: [],
        },
      ],
    }

    await writeTeamFileAsync(sanitizedTeamName, teamFile)
    await mkdir(getTasksDir(sanitizedTeamName), { recursive: true })
    await ensureTasksDir(sanitizedTeamName)
    setLeaderTeamName(sanitizedTeamName)
    registerTeamForSessionCleanup(sanitizedTeamName)

    const nextTeamContext: TeamContext = {
      teamName: sanitizedTeamName,
      teamFilePath,
      leadAgentId,
      selfAgentId: leadAgentId,
      selfAgentName: TEAM_LEAD_NAME,
      isLeader: true,
      teammates: {},
    }

    context.setAppState?.(prev => ({
      ...prev,
      teamContext: nextTeamContext,
    }))

    return {
      data: {
        team_name: sanitizedTeamName,
        team_file_path: teamFilePath,
        lead_agent_id: leadAgentId,
      },
    }
  },
})
