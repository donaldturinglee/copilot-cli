/**
 * `AgentTool` (`Agent`, alias `Task`) built with `buildTool()`:
 * - Synchronous foreground execution with mid-flight backgrounding (`registerAgentForeground` / `backgroundLocalAgentTask`)
 * - Asynchronous background execution (`run_in_background: true` -> `LocalAgentTask`)
 * - Implicit Fork subagent prompt-cache sharing (`runImplicitForkSubagent` -> `runForkedAgent` with `skipCacheWrite: true`) + anti-recursive fork guard
 * - Git worktree isolation (`isolation: 'worktree'`) without parent CWD mutation
 * - Pluggable Swarm teammate spawning (`team_name` + `name` via `registerTeammateSpawner`)
 */

import React from 'react'
import { z } from 'zod/v4'
import {
  clearInvokedSkillsForAgent,
  getSdkAgentProgressSummariesEnabled,
} from '../../bootstrap/state.js'
import {
  enhanceSystemPromptWithEnvDetails,
  getSystemPrompt,
} from '../../constants/prompts.js'
import {
  BASH_TOOL_NAME,
  FILE_READ_TOOL_NAME,
} from '../../constants/tools.js'
import { Text } from '../../ink/components/text.js'
import type { QueryDeps } from '../../query/deps.js'
import { getFeatureValueCachedMayBeStale } from '../../services/analytics/growthbook.js'
import {
  logEvent,
  type VerifiedNonSensitiveAnalyticsMetadata,
} from '../../services/analytics/index.js'
import { clearDumpState } from '../../services/api/dump_prompts.js'
import {
  appendFallbackAgentTaskOutput,
  completeAgentTask as completeAsyncAgent,
  createActivityDescriptionResolver,
  createProgressTracker,
  enqueueAgentNotification,
  failAgentTask as failAsyncAgent,
  getProgressUpdate,
  getTokenCountFromTracker,
  isLocalAgentTask,
  killAsyncAgent,
  registerAgentForeground,
  registerAsyncAgent,
  unregisterAgentForeground,
  updateAgentProgress as updateAsyncAgentProgress,
  updateProgressFromMessage,
} from '../../tasks/local_agent_task/local_agent_task.js'
import {
  type AnyTool,
  buildTool,
  type ToolDef,
  toolMatchesName,
  type ToolUseContext,
} from '../../tool.js'
import { assembleToolPool } from '../../tools.js'
import type { CanUseToolFn } from '../../types/forward.js'
import { asAgentId } from '../../types/ids.js'
import type {
  AssistantMessage,
  Message,
  NormalizedUserMessage,
} from '../../types/message.js'
import {
  PERMISSION_MODES,
  type PermissionMode,
  type PermissionResult,
} from '../../types/permissions.js'
import type { AgentToolProgress, ShellProgress } from '../../types/tools.js'
import {
  isInProcessTeammate,
  runWithAgentContext,
} from '../../utilities/agent_context.js'
import { createAgentId } from '../../utilities/agent_id.js'
import { isAgentSwarmsEnabled } from '../../utilities/agent_swarms_enabled.js'
import { getCwd, runWithCwdOverride } from '../../utilities/cwd.js'
import { logForDebugging } from '../../utilities/debug.js'
import { isEnvTruthy } from '../../utilities/env_utils.js'
import { AbortError, errorMessage, toError } from '../../utilities/errors.js'
import {
  type CacheSafeParams,
  getLastCacheSafeParams,
} from '../../utilities/forked_agent.js'
import { lazySchema } from '../../utilities/lazy_schema.js'
import {
  createUserMessage,
  extractTextContent,
  isSyntheticMessage,
  normalizeMessages,
} from '../../utilities/messages.js'
import { getQuerySourceForAgent } from '../../utilities/prompt_category.js'
import { enqueueSdkEvent } from '../../utilities/sdk_event_queue.js'
import { sleep } from '../../utilities/sleep.js'
import {
  asSystemPrompt,
  buildEffectiveSystemPrompt,
  type SystemPrompt,
} from '../../utilities/system_prompt.js'
import { getTaskOutputPath } from '../../utilities/task/disk_output.js'
import { getParentSessionId, getTeamName, isTeammate } from '../../utilities/teammate.js'
import { setAgentColor } from './agent_color_manager.js'
import {
  agentToolResultSchema,
  classifyHandoffIfNeeded,
  emitTaskProgress,
  extractPartialResult,
  filterDeniedAgents,
  finalizeAgentTool,
  getAgentModel,
  getDenyRuleForAgent,
  getLastToolUseName,
  recordSidechainTranscript,
  runAsyncAgentLifecycle,
  writeAgentMetadata,
} from './agent_tool_utils.js'
import { GENERAL_PURPOSE_AGENT } from './built_in/general_purpose_agent.js'
import { getBuiltInAgents } from './built_in_agents.js'
import {
  AGENT_TOOL_NAME,
  LEGACY_AGENT_TOOL_NAME,
  ONE_SHOT_BUILTIN_AGENT_TYPES,
} from './constants.js'
import {
  assertNotRecursiveFork,
  FORK_AGENT,
  FORK_SUBAGENT_TYPE,
  isForkSubagentEnabled,
  runImplicitForkSubagent,
} from './fork_subagent.js'
import {
  type AgentDefinition,
  filterAgentsByMcpRequirements,
  hasRequiredMcpServers,
  isBuiltInAgent,
} from './load_agents_dir.js'
import { getPrompt } from './prompt.js'
import {
  getTeammateSpawner,
  registerTeammateSpawner,
  type TeammateSpawnData,
} from './resume_agent.js'
import {
  cleanupIsolatedAgentWorktree,
  createIsolatedAgentWorktree,
  type IsolatedAgentWorktree,
  type IsolatedWorktreeCleanupResult,
  runAgent,
} from './run_agent.js'
import {
  renderGroupedAgentToolUse,
  renderToolResultMessage,
  renderToolUseErrorMessage,
  renderToolUseMessage,
  renderToolUseProgressMessage,
  renderToolUseRejectedMessage,
  renderToolUseTag,
  userFacingName,
  userFacingNameBackgroundColor,
} from './ui.js'

export { registerTeammateSpawner }

const PROGRESS_THRESHOLD_MS = 2_000

function isBackgroundTasksDisabled(): boolean {
  return (
    isEnvTruthy(process.env.COPILOT_CLI_DISABLE_BACKGROUND_TASKS) ||
    isEnvTruthy(process.env.COPILOT_CLI_DISABLE_BACKGROUND_TASKS)
  )
}

function getAutoBackgroundMs(): number {
  if (
    isEnvTruthy(process.env.COPILOT_CLI_AUTO_BACKGROUND_TASKS) ||
    isEnvTruthy(process.env.COPILOT_AUTO_BACKGROUND_TASKS) ||
    getFeatureValueCachedMayBeStale('copilot_auto_background_agents', false)
  ) {
    return 120_000
  }
  return 0
}

function isCoordinatorMode(): boolean {
  return (
    isEnvTruthy(process.env.COPILOT_CLI_COORDINATOR_MODE) ||
    isEnvTruthy(process.env.COPILOT_CLI_COORDINATOR_MODE)
  )
}

export const inputSchema = lazySchema(() =>
  z.object({
    description: z
      .string()
      .describe('A short (3-5 word) description of the task'),
    prompt: z.string().describe('The task for the agent to perform'),
    subagent_type: z
      .string()
      .optional()
      .describe('The type of specialized agent to use for this task'),
    model: z
      .enum(['sonnet', 'opus', 'haiku'])
      .optional()
      .describe(
        "Optional model override for this agent. Takes precedence over the agent definition's model frontmatter. If omitted, uses the agent definition's model, or inherits from the parent.",
      ),
    run_in_background: z
      .boolean()
      .optional()
      .describe(
        'Set to true to run this agent in the background. You will be notified when it completes.',
      ),
    name: z
      .string()
      .optional()
      .describe(
        'Name for the spawned agent. Makes it addressable via SendMessage({to: name}) while running.',
      ),
    team_name: z
      .string()
      .optional()
      .describe(
        'Team name for spawning. Uses current team context if omitted.',
      ),
    mode: z
      .enum(PERMISSION_MODES)
      .optional()
      .describe(
        'Permission mode for spawned teammate (e.g., "plan" to require plan approval).',
      ),
    isolation: z
      .enum(['worktree'])
      .optional()
      .describe(
        'Isolation mode. "worktree" creates a temporary git worktree so the agent works on an isolated copy of the repo.',
      ),
    cwd: z
      .string()
      .optional()
      .describe(
        'Absolute path to run the agent in. Mutually exclusive with isolation: "worktree".',
      ),
  }),
)

export type AgentToolInput = z.infer<ReturnType<typeof inputSchema>>

export const outputSchema = lazySchema(() => {
  const syncOutputSchema = agentToolResultSchema().extend({
    status: z.literal('completed'),
    prompt: z.string(),
    worktreePath: z.string().optional(),
    worktreeBranch: z.string().optional(),
  })
  const asyncOutputSchema = z.object({
    status: z.literal('async_launched'),
    isAsync: z.boolean().optional(),
    agentId: z.string().describe('The ID of the async agent'),
    description: z.string().describe('The description of the task'),
    prompt: z.string().describe('The prompt for the agent'),
    outputFile: z
      .string()
      .describe('Path to the output file for checking agent progress'),
    canReadOutputFile: z
      .boolean()
      .optional()
      .describe(
        'Whether the calling agent has Read/Bash tools to check progress',
      ),
  })
  return z.union([syncOutputSchema, asyncOutputSchema])
})

export type AgentToolOutput = z.input<ReturnType<typeof outputSchema>>

type TeammateSpawnedOutput = TeammateSpawnData & {
  status: 'teammate_spawned'
  prompt: string
}

export type RemoteLaunchedOutput = {
  status: 'remote_launched'
  taskId: string
  sessionUrl: string
  description: string
  prompt: string
  outputFile: string
}

type InternalAgentOutput =
  | AgentToolOutput
  | TeammateSpawnedOutput
  | RemoteLaunchedOutput

export type Progress = AgentToolProgress | ShellProgress

function getAssistantTextLength(msg: AssistantMessage): number {
  let len = 0
  for (const block of msg.message.content) {
    if (block.type === 'text') {
      len += block.text.length
    }
  }
  return len
}

export const AgentTool = buildTool({
  name: AGENT_TOOL_NAME,
  aliases: [LEGACY_AGENT_TOOL_NAME],
  searchHint: 'delegate work to a subagent',
  maxResultSizeChars: 100_000,

  async description() {
    return 'Launch a new agent'
  },

  async prompt({ agents, tools, getToolPermissionContext, allowedAgentTypes }) {
    const toolPermissionContext = await getToolPermissionContext()
    const mcpServersWithTools: string[] = []
    for (const tool of tools) {
      if (tool.name?.startsWith('mcp__')) {
        const parts = tool.name.split('__')
        const serverName = parts[1]
        if (serverName && !mcpServersWithTools.includes(serverName)) {
          mcpServersWithTools.push(serverName)
        }
      }
    }

    const typedAgents = (
      agents.length > 0 ? agents : getBuiltInAgents()
    ) as readonly AgentDefinition[]
    const agentsWithMcp = filterAgentsByMcpRequirements(
      [...typedAgents],
      mcpServersWithTools,
    )
    const filteredAgents = filterDeniedAgents(
      agentsWithMcp,
      toolPermissionContext,
      AGENT_TOOL_NAME,
    )

    return getPrompt(filteredAgents, isCoordinatorMode(), allowedAgentTypes)
  },

  get inputSchema() {
    return inputSchema()
  },

  get outputSchema() {
    return outputSchema()
  },

  async call(
    {
      prompt,
      subagent_type,
      description,
      model: modelParam,
      run_in_background,
      name,
      team_name,
      mode: spawnMode,
      isolation,
      cwd,
    }: AgentToolInput,
    toolUseContext: ToolUseContext,
    rawCanUseTool: unknown,
    rawAssistantMessage: unknown,
    onProgress?,
  ) {
    const startTime = Date.now()
    const canUseTool: CanUseToolFn =
      typeof rawCanUseTool === 'function'
        ? (rawCanUseTool as CanUseToolFn)
        : async (_tool, input) => ({ behavior: 'allow', updatedInput: input })
    const assistantMessage = rawAssistantMessage as AssistantMessage | undefined
    const injectedDeps = toolUseContext.options?.queryDeps as
      | QueryDeps
      | undefined

    const isCoordinator = isCoordinatorMode()
    const model = isCoordinator ? undefined : modelParam

    const appState = toolUseContext.getAppState?.()
    const permissionMode: PermissionMode =
      appState?.toolPermissionContext.mode ??
      toolUseContext.permissionMode ??
      'default'
    const rootSetAppState =
      (toolUseContext.setAppStateForTasks as
        | Parameters<typeof registerAsyncAgent>[0]['setAppState']
        | undefined) ?? toolUseContext.setAppState

    // Resolve Swarm team spawning (`team_name` + `name`)
    const teamContext = (
      appState as unknown as { teamContext?: { teamName?: string } } | undefined
    )?.teamContext
    const resolvedTeamName =
      team_name ||
      (isAgentSwarmsEnabled() ? getTeamName(teamContext) : undefined)

    if (team_name && !isAgentSwarmsEnabled() && !getTeammateSpawner()) {
      throw new Error('Agent Teams is not yet available on your plan.')
    }

    if (isTeammate() && resolvedTeamName && name) {
      throw new Error(
        'Teammates cannot spawn other teammates — the team roster is flat. To spawn a subagent instead, omit the `name` parameter.',
      )
    }

    if (isInProcessTeammate() && resolvedTeamName && run_in_background === true) {
      throw new Error(
        'In-process teammates cannot spawn background agents. Use run_in_background=false for synchronous subagents.',
      )
    }

    const optActiveAgents =
      toolUseContext.options?.agentDefinitions?.activeAgents
    const appActiveAgents = appState?.agentDefinitions.activeAgents
    const allConfiguredAgents = (
      optActiveAgents && optActiveAgents.length > 0
        ? optActiveAgents
        : appActiveAgents && appActiveAgents.length > 0
          ? appActiveAgents
          : getBuiltInAgents()
    ) as readonly AgentDefinition[]

    if (resolvedTeamName && name) {
      const spawner = getTeammateSpawner()
      if (!spawner) {
        throw new Error(
          `Team '${resolvedTeamName}' teammate spawner is not registered.`,
        )
      }
      const agentDef = subagent_type
        ? allConfiguredAgents.find(a => a.agentType === subagent_type)
        : undefined
      if (agentDef?.color && subagent_type) {
        setAgentColor(subagent_type, agentDef.color)
      }
      const result = await spawner(
        {
          name,
          prompt,
          description,
          team_name: resolvedTeamName,
          use_splitpane: true,
          plan_mode_required: spawnMode === 'plan',
          model: model ?? agentDef?.model,
          agent_type: subagent_type,
          invokingRequestId: assistantMessage?.requestId,
        },
        toolUseContext,
      )
      const spawnResult: TeammateSpawnedOutput = {
        status: 'teammate_spawned',
        prompt,
        ...result.data,
      }
      return {
        data: spawnResult as unknown as AgentToolOutput,
      }
    }

    // Determine whether this call uses the implicit Fork subagent path:
    // 1. Explicit `subagent_type === 'fork'`
    // 2. Omitted `subagent_type` when fork mode is enabled OR parent `CacheSafeParams` snapshot exists
    // Always enforce anti-recursive fork guard first whenever `!subagent_type` or `subagent_type === 'fork'`.
    const currentQuerySource = toolUseContext.options?.querySource as
      | string
      | undefined
    if (!subagent_type || subagent_type === FORK_SUBAGENT_TYPE) {
      assertNotRecursiveFork(toolUseContext.messages, currentQuerySource)
    }

    const parentCacheSnapshot =
      (toolUseContext.options?.cacheSafeParams as CacheSafeParams | undefined) ??
      getLastCacheSafeParams()
    const isForkPath =
      subagent_type === FORK_SUBAGENT_TYPE ||
      (!subagent_type &&
        (isForkSubagentEnabled() || parentCacheSnapshot !== null))

    let selectedAgent: AgentDefinition
    if (isForkPath) {
      selectedAgent = FORK_AGENT
    } else {
      const effectiveType = subagent_type ?? GENERAL_PURPOSE_AGENT.agentType
      const allowedAgentTypes = (
        toolUseContext.options?.agentDefinitions as
          | { allowedAgentTypes?: readonly string[] }
          | undefined
      )?.allowedAgentTypes

      const candidateAgents = allowedAgentTypes
        ? allConfiguredAgents.filter(a =>
            allowedAgentTypes.includes(a.agentType),
          )
        : allConfiguredAgents

      const permittedAgents = appState
        ? filterDeniedAgents(
            candidateAgents,
            appState.toolPermissionContext,
            AGENT_TOOL_NAME,
          )
        : [...candidateAgents]

      const found = permittedAgents.find(a => a.agentType === effectiveType)
      if (!found) {
        if (appState) {
          const existsButDenied = allConfiguredAgents.find(
            a => a.agentType === effectiveType,
          )
          if (existsButDenied) {
            const denyRule = getDenyRuleForAgent(
              appState.toolPermissionContext,
              AGENT_TOOL_NAME,
              effectiveType,
            )
            throw new Error(
              `Agent type '${effectiveType}' has been denied by permission rule '${AGENT_TOOL_NAME}(${effectiveType})' from ${denyRule?.source ?? 'settings'}.`,
            )
          }
        }
        throw new Error(
          `Agent type '${effectiveType}' not found. Available agents: ${permittedAgents.map(a => a.agentType).join(', ')}`,
        )
      }
      selectedAgent = found
    }

    if (
      isInProcessTeammate() &&
      resolvedTeamName &&
      selectedAgent.background === true
    ) {
      throw new Error(
        `In-process teammates cannot spawn background agents. Agent '${selectedAgent.agentType}' has background: true in its definition.`,
      )
    }

    // Validate required MCP servers if declared
    const requiredMcpServers = selectedAgent.requiredMcpServers
    if (requiredMcpServers?.length && appState) {
      const hasPending = appState.mcp.clients.some(
        c =>
          c.type === 'pending' &&
          requiredMcpServers.some(pattern =>
            c.name.toLowerCase().includes(pattern.toLowerCase()),
          ),
      )
      let currentAppState = appState
      if (hasPending) {
        const deadline = Date.now() + 30_000
        while (Date.now() < deadline) {
          await sleep(500)
          if (toolUseContext.getAppState) {
            currentAppState = toolUseContext.getAppState()
          }
          const hasFailed = currentAppState.mcp.clients.some(
            c =>
              c.type === 'failed' &&
              requiredMcpServers.some(pattern =>
                c.name.toLowerCase().includes(pattern.toLowerCase()),
              ),
          )
          if (hasFailed) break
          const stillPending = currentAppState.mcp.clients.some(
            c =>
              c.type === 'pending' &&
              requiredMcpServers.some(pattern =>
                c.name.toLowerCase().includes(pattern.toLowerCase()),
              ),
          )
          if (!stillPending) break
        }
      }

      const serversWithTools: string[] = []
      for (const tool of currentAppState.mcp.tools) {
        if (tool.name?.startsWith('mcp__')) {
          const serverName = tool.name.split('__')[1]
          if (serverName && !serversWithTools.includes(serverName)) {
            serversWithTools.push(serverName)
          }
        }
      }
      if (!hasRequiredMcpServers(selectedAgent, serversWithTools)) {
        const missing = requiredMcpServers.filter(
          pattern =>
            !serversWithTools.some(s =>
              s.toLowerCase().includes(pattern.toLowerCase()),
            ),
        )
        throw new Error(
          `Agent '${selectedAgent.agentType}' requires MCP servers matching: ${missing.join(', ')}. MCP servers with tools: ${serversWithTools.length > 0 ? serversWithTools.join(', ') : 'none'}. Use /mcp to configure and authenticate the required MCP servers.`,
        )
      }
    }

    if (selectedAgent.color) {
      setAgentColor(selectedAgent.agentType, selectedAgent.color)
    }

    const resolvedAgentModel = getAgentModel(
      selectedAgent.model,
      toolUseContext.options?.mainLoopModel ?? appState?.mainLoopModel ?? 'sonnet',
      isForkPath ? undefined : model,
      permissionMode,
    )

    const forceAsyncByEnv = isEnvTruthy(
      process.env.COPILOT_CLI_FORCE_ASYNC_AGENTS,
    )
    const shouldRunAsync =
      (run_in_background === true ||
        selectedAgent.background === true ||
        isCoordinator ||
        forceAsyncByEnv ||
        Boolean(appState?.kairosEnabled)) &&
      !isBackgroundTasksDisabled()

    logEvent('copilot_agent_tool_selected', {
      agent_type:
        selectedAgent.agentType as VerifiedNonSensitiveAnalyticsMetadata,
      model: resolvedAgentModel as VerifiedNonSensitiveAnalyticsMetadata,
      source: selectedAgent.source as VerifiedNonSensitiveAnalyticsMetadata,
      color: selectedAgent.color as VerifiedNonSensitiveAnalyticsMetadata,
      is_built_in_agent: isBuiltInAgent(selectedAgent),
      is_resume: false,
      is_async: shouldRunAsync,
      is_fork: isForkPath,
    })

    if (cwd && isolation === 'worktree') {
      throw new Error(
        'Parameters `cwd` and `isolation: "worktree"` are mutually exclusive.',
      )
    }

    const effectiveIsolation = cwd
      ? undefined
      : (isolation ?? selectedAgent.isolation)

    const earlyAgentId = createAgentId()
    const parentCwdBeforeSpawn = getCwd()

    let worktreeHandle: IsolatedAgentWorktree | null = null
    if (effectiveIsolation === 'worktree') {
      const slug = `agent-${String(earlyAgentId).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 12) || 'subagent'}`
      worktreeHandle = await createIsolatedAgentWorktree(slug, {
        cwd: parentCwdBeforeSpawn,
        permissionMode,
        toolUseContext,
      })
    }

    const cwdOverridePath = cwd ?? worktreeHandle?.worktreePath
    const wrapWithCwd = <T,>(fn: () => T): T =>
      cwdOverridePath ? runWithCwdOverride(cwdOverridePath, fn) : fn()

    const cleanupWorktreeIfNeeded =
      async (): Promise<IsolatedWorktreeCleanupResult> => {
        if (!worktreeHandle) return {}
        const handle = worktreeHandle
        worktreeHandle = null
        const result = await cleanupIsolatedAgentWorktree(handle, {
          permissionMode,
          toolUseContext,
        })
        if (!result.worktreePath) {
          void writeAgentMetadata(earlyAgentId, {
            agentType: selectedAgent.agentType,
            ...(description ? { description } : {}),
          }).catch(err =>
            logForDebugging(`Failed to clear worktree metadata: ${err}`),
          )
        }
        return result
      }

    // Build fallback parent system prompt if fork path has no CacheSafeParams snapshot yet
    let forkFallbackSystemPrompt: SystemPrompt | undefined
    if (isForkPath && !parentCacheSnapshot) {
      const rendered = toolUseContext.options?.renderedSystemPrompt as
        | SystemPrompt
        | undefined
      if (rendered) {
        forkFallbackSystemPrompt = rendered
      } else {
        const additionalDirs = appState
          ? Array.from(
              appState.toolPermissionContext.additionalWorkingDirectories.keys(),
            )
          : []
        const defaultPrompt = await getSystemPrompt(
          toolUseContext.options?.tools ?? [],
          toolUseContext.options?.mainLoopModel ?? 'sonnet',
          additionalDirs,
          appState?.mcp.clients ?? [],
        )
        forkFallbackSystemPrompt = buildEffectiveSystemPrompt({
          defaultSystemPrompt: defaultPrompt,
          customSystemPrompt: toolUseContext.options?.customSystemPrompt as
            | string
            | undefined,
          appendSystemPrompt: toolUseContext.options?.appendSystemPrompt as
            | string
            | undefined,
        })
      }
    }

    let enhancedSystemPrompt: string[] | undefined
    if (!isForkPath && !cwdOverridePath) {
      try {
        const additionalDirs = appState
          ? Array.from(
              appState.toolPermissionContext.additionalWorkingDirectories.keys(),
            )
          : []
        const rawPrompt = selectedAgent.getSystemPrompt({ toolUseContext })
        const enhanced = await enhanceSystemPromptWithEnvDetails(
          rawPrompt,
          resolvedAgentModel,
          additionalDirs,
        )
        enhancedSystemPrompt = [enhanced]
      } catch (err) {
        logForDebugging(
          `Failed to prebuild system prompt for agent ${selectedAgent.agentType}: ${errorMessage(err)}`,
        )
      }
    }

    const promptMessages: Message[] = [createUserMessage({ content: prompt })]

    const contextToolUseId =
      typeof toolUseContext.toolUseId === 'string'
        ? toolUseContext.toolUseId
        : undefined
    const workerTools =
      toolUseContext.options?.tools && !appState
        ? toolUseContext.options.tools
        : appState
          ? assembleToolPool(
              {
                ...appState.toolPermissionContext,
                mode: selectedAgent.permissionMode ?? 'acceptEdits',
              },
              appState.mcp.tools as unknown as readonly AnyTool[],
              {
                baseTools: toolUseContext.options?.tools,
              },
            )
          : []

    const metadata = {
      prompt,
      resolvedAgentModel,
      isBuiltInAgent: isBuiltInAgent(selectedAgent),
      startTime,
      agentType: selectedAgent.agentType,
      isAsync: shouldRunAsync,
    }

    // Unified stream factory supporting BOTH implicit Fork (`runImplicitForkSubagent` ->
    // `runForkedAgent` with `skipCacheWrite: true`) and standard `runAgent`.
    const makeExecutionStream = (options: {
      agentId: string
      isAsyncRun: boolean
      abortController?: AbortController
      onCacheSafeParams?: (params: CacheSafeParams) => void
    }): AsyncGenerator<Message, void> => {
      if (isForkPath) {
        return (async function* (): AsyncGenerator<Message, void> {
          const forkAgentId = asAgentId(options.agentId)
          await writeAgentMetadata(forkAgentId, {
            agentType: FORK_SUBAGENT_TYPE,
            ...(worktreeHandle?.worktreePath
              ? { worktreePath: worktreeHandle.worktreePath }
              : {}),
            ...(worktreeHandle?.worktreeBranch
              ? { worktreeBranch: worktreeHandle.worktreeBranch }
              : {}),
            ...(description ? { description } : {}),
          }).catch(() => {})

          const runForkCall = () =>
            runImplicitForkSubagent({
              directive: prompt,
              assistantMessage,
              toolUseContext,
              canUseTool,
              cacheSafeParams: parentCacheSnapshot,
              fallbackSystemPrompt: forkFallbackSystemPrompt,
              worktreeNotice: worktreeHandle
                ? {
                    parentCwd: parentCwdBeforeSpawn,
                    worktreeCwd: worktreeHandle.worktreePath,
                  }
                : undefined,
              overrides: {
                agentId: forkAgentId,
                abortController: options.abortController,
                shareAbortController:
                  !options.isAsyncRun && !options.abortController,
                shareSetAppState: !options.isAsyncRun,
              },
              deps: injectedDeps,
            })

          const forkResult = cwdOverridePath
            ? await runWithCwdOverride(cwdOverridePath, runForkCall)
            : await runForkCall()

          if (forkResult.messages.length > 0) {
            await recordSidechainTranscript(
              forkResult.messages,
              forkAgentId,
            ).catch(() => {})
          }

          for (const msg of forkResult.messages) {
            yield msg
          }
        })()
      }

      return runAgent({
        agentDefinition: selectedAgent,
        promptMessages,
        toolUseContext,
        canUseTool,
        isAsync: options.isAsyncRun,
        querySource:
          (toolUseContext.options?.querySource as Parameters<
            typeof runAgent
          >[0]['querySource']) ??
          getQuerySourceForAgent(
            selectedAgent.agentType,
            isBuiltInAgent(selectedAgent),
          ),
        model,
        override: {
          ...(enhancedSystemPrompt
            ? { systemPrompt: asSystemPrompt(enhancedSystemPrompt) }
            : {}),
          agentId: asAgentId(options.agentId),
          ...(options.abortController
            ? { abortController: options.abortController }
            : {}),
        },
        availableTools: workerTools,
        worktreePath: worktreeHandle?.worktreePath,
        worktreeBranch: worktreeHandle?.worktreeBranch,
        description,
        onCacheSafeParams: options.onCacheSafeParams,
        isCoordinator,
        deps: injectedDeps,
      })
    }

    // =========================================================================
    // Asynchronous Background Execution (`run_in_background: true`)
    // =========================================================================
    if (shouldRunAsync) {
      if (!rootSetAppState) {
        throw new Error(
          'Background agent execution requires an AppState store setter (`setAppState`).',
        )
      }

      const asyncAgentId = String(earlyAgentId)
      const agentBackgroundTask = registerAsyncAgent({
        agentId: asyncAgentId,
        description,
        prompt,
        selectedAgent,
        setAppState: rootSetAppState,
        toolUseId: contextToolUseId,
      })

      if (name) {
        rootSetAppState(prev => {
          const next = new Map(prev.agentNameRegistry)
          next.set(name, asAgentId(asyncAgentId))
          return {
            ...prev,
            agentNameRegistry: next,
          }
        })
      }

      const asyncAgentContext = {
        agentId: asyncAgentId,
        parentSessionId: getParentSessionId(),
        agentType: 'subagent' as const,
        subagentName: selectedAgent.agentType,
        isBuiltIn: isBuiltInAgent(selectedAgent),
        invokingRequestId: assistantMessage?.requestId,
        invocationKind: 'spawn' as const,
        invocationEmitted: false,
      }

      void runWithAgentContext(asyncAgentContext, () =>
        wrapWithCwd(() =>
          runAsyncAgentLifecycle({
            taskId: agentBackgroundTask.agentId,
            abortController: agentBackgroundTask.abortController!,
            makeStream: onCacheSafeParams =>
              makeExecutionStream({
                agentId: agentBackgroundTask.agentId,
                isAsyncRun: true,
                abortController: agentBackgroundTask.abortController!,
                onCacheSafeParams,
              }),
            metadata,
            description,
            toolUseContext,
            rootSetAppState,
            agentIdForCleanup: asyncAgentId,
            enableSummarization:
              isCoordinator ||
              isForkSubagentEnabled() ||
              getSdkAgentProgressSummariesEnabled(),
            toolUseId: contextToolUseId,
            getWorktreeResult: cleanupWorktreeIfNeeded,
            deps: injectedDeps,
          }),
        ),
      )

      const canReadOutputFile = (toolUseContext.options?.tools ?? []).some(
        t =>
          toolMatchesName(t, FILE_READ_TOOL_NAME) ||
          toolMatchesName(t, BASH_TOOL_NAME),
      )

      return {
        data: {
          isAsync: true,
          status: 'async_launched' as const,
          agentId: agentBackgroundTask.agentId,
          description,
          prompt,
          outputFile: getTaskOutputPath(agentBackgroundTask.agentId),
          canReadOutputFile,
        },
      }
    }

    // =========================================================================
    // Synchronous Foreground Execution (With Mid-Flight Backgrounding Support)
    // =========================================================================
    const syncAgentId = earlyAgentId
    const syncAgentContext = {
      agentId: syncAgentId,
      parentSessionId: getParentSessionId(),
      agentType: 'subagent' as const,
      subagentName: selectedAgent.agentType,
      isBuiltIn: isBuiltInAgent(selectedAgent),
      invokingRequestId: assistantMessage?.requestId,
      invocationKind: 'spawn' as const,
      invocationEmitted: false,
    }

    return runWithAgentContext(syncAgentContext, () =>
      wrapWithCwd(async () => {
        const agentMessages: Message[] = []
        const agentStartTime = Date.now()
        const availableForProgress = toolUseContext.options?.tools ?? []
        const syncTracker = createProgressTracker()
        const syncResolveActivity =
          createActivityDescriptionResolver(availableForProgress)

        if (promptMessages.length > 0 && onProgress && assistantMessage) {
          const normalizedPromptMessages = normalizeMessages(promptMessages)
          const normalizedFirstMessage = normalizedPromptMessages.find(
            (m): m is NormalizedUserMessage => m.type === 'user',
          )
          if (normalizedFirstMessage) {
            onProgress({
              toolUseId: `agent_${assistantMessage.message.id}`,
              data: {
                message: normalizedFirstMessage,
                type: 'agent_progress',
                prompt,
                agentId: syncAgentId,
              },
            })
          }
        }

        let foregroundTaskId: string | undefined
        let backgroundPromise: Promise<{ type: 'background' }> | undefined
        let cancelAutoBackground: (() => void) | undefined

        if (!isBackgroundTasksDisabled() && rootSetAppState) {
          const registration = registerAgentForeground({
            agentId: syncAgentId,
            description,
            prompt,
            selectedAgent,
            setAppState: rootSetAppState,
            toolUseId: contextToolUseId,
            autoBackgroundMs: getAutoBackgroundMs() || undefined,
          })
          foregroundTaskId = registration.taskId
          backgroundPromise = registration.backgroundSignal.then(() => ({
            type: 'background' as const,
          }))
          cancelAutoBackground = registration.cancelAutoBackground
        }

        let backgroundHintShown = false
        let wasBackgrounded = false

        const agentIterator = makeExecutionStream({
          agentId: syncAgentId,
          isAsyncRun: false,
        })[Symbol.asyncIterator]()

        let syncAgentError: Error | undefined
        let wasAborted = false
        let worktreeResult: IsolatedWorktreeCleanupResult = {}

        try {
          while (true) {
            const elapsed = Date.now() - agentStartTime
            if (
              !isBackgroundTasksDisabled() &&
              !backgroundHintShown &&
              elapsed >= PROGRESS_THRESHOLD_MS &&
              toolUseContext.setToolJSX
            ) {
              backgroundHintShown = true
              toolUseContext.setToolJSX({
                jsx: (
                  <Text dimColor>Press Ctrl+B to run in background</Text>
                ),
                shouldHidePromptInput: false,
                shouldContinueAnimation: true,
                showSpinner: true,
              })
            }

            const nextMessagePromise = agentIterator.next()
            const raceResult = backgroundPromise
              ? await Promise.race([
                  nextMessagePromise.then(r => ({
                    type: 'message' as const,
                    result: r,
                  })),
                  backgroundPromise,
                ])
              : {
                  type: 'message' as const,
                  result: await nextMessagePromise,
                }

            if (
              raceResult.type === 'background' &&
              foregroundTaskId &&
              rootSetAppState
            ) {
              const latestState = toolUseContext.getAppState?.()
              const task = latestState?.tasks[foregroundTaskId]
              if (isLocalAgentTask(task) && task.isBackgrounded) {
                const backgroundedTaskId = foregroundTaskId
                wasBackgrounded = true

                void runWithAgentContext(syncAgentContext, () =>
                  wrapWithCwd(async () => {
                    try {
                      await Promise.race([
                        agentIterator.return
                          ? agentIterator.return().catch(() => {})
                          : Promise.resolve(),
                        sleep(1_000),
                      ])

                      const tracker = createProgressTracker()
                      const resolveActivity2 =
                        createActivityDescriptionResolver(availableForProgress)
                      for (const existingMsg of agentMessages) {
                        updateProgressFromMessage(
                          tracker,
                          existingMsg,
                          resolveActivity2,
                          availableForProgress,
                        )
                      }

                      for await (const msg of makeExecutionStream({
                        agentId: backgroundedTaskId,
                        isAsyncRun: true,
                        abortController: task.abortController,
                      })) {
                        agentMessages.push(msg)
                        void appendFallbackAgentTaskOutput(
                          backgroundedTaskId,
                          msg,
                        )
                        updateProgressFromMessage(
                          tracker,
                          msg,
                          resolveActivity2,
                          availableForProgress,
                        )
                        updateAsyncAgentProgress(
                          backgroundedTaskId,
                          getProgressUpdate(tracker),
                          rootSetAppState,
                        )
                        const lastToolName = getLastToolUseName(msg)
                        if (lastToolName) {
                          emitTaskProgress(
                            tracker,
                            backgroundedTaskId,
                            contextToolUseId,
                            description,
                            startTime,
                            lastToolName,
                          )
                        }
                      }

                      const agentResult = finalizeAgentTool(
                        agentMessages,
                        backgroundedTaskId,
                        { ...metadata, isAsync: true },
                      )
                      const bgWorktree = await cleanupWorktreeIfNeeded()
                      completeAsyncAgent(
                        agentResult,
                        rootSetAppState,
                        bgWorktree,
                      )

                      const finalMessage = extractTextContent(
                        agentResult.content,
                        '\n',
                      )
                      enqueueAgentNotification({
                        taskId: backgroundedTaskId,
                        description,
                        status: 'completed',
                        setAppState: rootSetAppState,
                        finalMessage,
                        usage: {
                          totalTokens: getTokenCountFromTracker(tracker),
                          toolUses: agentResult.totalToolUseCount,
                          durationMs: agentResult.totalDurationMs,
                        },
                        toolUseId: contextToolUseId,
                        ...bgWorktree,
                      })
                    } catch (err) {
                      if (
                        err instanceof AbortError ||
                        task.abortController?.signal.aborted
                      ) {
                        killAsyncAgent(backgroundedTaskId, rootSetAppState)
                        const bgWorktree = await cleanupWorktreeIfNeeded()
                        const partialResult =
                          extractPartialResult(agentMessages)
                        enqueueAgentNotification({
                          taskId: backgroundedTaskId,
                          description,
                          status: 'killed',
                          setAppState: rootSetAppState,
                          toolUseId: contextToolUseId,
                          finalMessage: partialResult,
                          ...bgWorktree,
                        })
                        return
                      }
                      const errMsg = errorMessage(err)
                      const bgWorktree = await cleanupWorktreeIfNeeded()
                      failAsyncAgent(
                        backgroundedTaskId,
                        errMsg,
                        rootSetAppState,
                        bgWorktree,
                      )
                      enqueueAgentNotification({
                        taskId: backgroundedTaskId,
                        description,
                        status: 'failed',
                        error: errMsg,
                        setAppState: rootSetAppState,
                        toolUseId: contextToolUseId,
                        ...bgWorktree,
                      })
                    } finally {
                      clearInvokedSkillsForAgent(syncAgentId)
                      clearDumpState()
                    }
                  }),
                )

                const canReadOutputFile = availableForProgress.some(
                  t =>
                    toolMatchesName(t, FILE_READ_TOOL_NAME) ||
                    toolMatchesName(t, BASH_TOOL_NAME),
                )
                return {
                  data: {
                    isAsync: true,
                    status: 'async_launched' as const,
                    agentId: backgroundedTaskId,
                    description,
                    prompt,
                    outputFile: getTaskOutputPath(backgroundedTaskId),
                    canReadOutputFile,
                  },
                }
              }
            }

            if (raceResult.type !== 'message') {
              continue
            }
            const { result } = raceResult
            if (result.done) break
            const message = result.value
            agentMessages.push(message)

            updateProgressFromMessage(
              syncTracker,
              message,
              syncResolveActivity,
              availableForProgress,
            )

            if (foregroundTaskId && rootSetAppState) {
              const lastToolName = getLastToolUseName(message)
              if (lastToolName) {
                emitTaskProgress(
                  syncTracker,
                  foregroundTaskId,
                  contextToolUseId,
                  description,
                  agentStartTime,
                  lastToolName,
                )
                if (getSdkAgentProgressSummariesEnabled()) {
                  updateAsyncAgentProgress(
                    foregroundTaskId,
                    getProgressUpdate(syncTracker),
                    rootSetAppState,
                  )
                }
              }
            }

            if (
              message.type === 'progress' &&
              (message.data.type === 'bash_progress' ||
                message.data.type === 'powershell_progress') &&
              onProgress
            ) {
              onProgress({
                toolUseId: message.toolUseId,
                data: message.data as unknown as Progress,
              })
            }

            if (message.type !== 'assistant' && message.type !== 'user') {
              continue
            }

            if (
              message.type === 'assistant' &&
              toolUseContext.setResponseLength
            ) {
              const contentLength = getAssistantTextLength(message)
              if (contentLength > 0) {
                toolUseContext.setResponseLength(len => len + contentLength)
              }
            }

            if (onProgress && assistantMessage) {
              const normalizedNew = normalizeMessages([message])
              for (const m of normalizedNew) {
                if (m.type !== 'assistant' && m.type !== 'user') continue
                const contentBlocks = Array.isArray(m.message.content)
                  ? m.message.content
                  : []
                for (const block of contentBlocks) {
                  if (
                    block.type !== 'tool_use' &&
                    block.type !== 'tool_result'
                  ) {
                    continue
                  }
                  onProgress({
                    toolUseId: `agent_${assistantMessage.message.id}`,
                    data: {
                      message: m,
                      type: 'agent_progress',
                      prompt: '',
                      agentId: syncAgentId,
                    },
                  })
                }
              }
            }
          }
        } catch (error) {
          if (error instanceof AbortError) {
            wasAborted = true
            throw error
          }
          logForDebugging(`Sync agent error: ${errorMessage(error)}`, {
            level: 'error',
          })
          syncAgentError = toError(error)
        } finally {
          if (toolUseContext.setToolJSX) {
            toolUseContext.setToolJSX(null)
          }

          if (foregroundTaskId && rootSetAppState) {
            unregisterAgentForeground(foregroundTaskId, rootSetAppState)
            if (!wasBackgrounded) {
              const progress = getProgressUpdate(syncTracker)
              enqueueSdkEvent({
                type: 'system',
                subtype: 'task_notification',
                task_id: foregroundTaskId,
                tool_use_id: contextToolUseId,
                status: syncAgentError
                  ? 'failed'
                  : wasAborted
                    ? 'stopped'
                    : 'completed',
                output_file: '',
                summary: description,
                usage: {
                  total_tokens: progress.tokenCount,
                  tool_uses: progress.toolUseCount,
                  duration_ms: Date.now() - agentStartTime,
                },
              })
            }
          }

          clearInvokedSkillsForAgent(syncAgentId)
          if (!wasBackgrounded) {
            clearDumpState()
          }
          cancelAutoBackground?.()

          if (!wasBackgrounded) {
            worktreeResult = await cleanupWorktreeIfNeeded()
          }
        }

        const lastMessage = agentMessages.findLast(
          m => m.type !== 'system' && m.type !== 'progress',
        )
        if (lastMessage && isSyntheticMessage(lastMessage)) {
          throw new AbortError()
        }

        if (syncAgentError) {
          const hasAssistantMessages = agentMessages.some(
            msg => msg.type === 'assistant',
          )
          if (!hasAssistantMessages) {
            throw syncAgentError
          }
        }

        const agentResult = finalizeAgentTool(
          agentMessages,
          syncAgentId,
          metadata,
        )

        if (appState) {
          const handoffWarning = await classifyHandoffIfNeeded({
            agentMessages,
            tools: availableForProgress,
            toolPermissionContext: appState.toolPermissionContext,
            abortSignal: toolUseContext.abortController.signal,
            subagentType: selectedAgent.agentType,
            totalToolUseCount: agentResult.totalToolUseCount,
          })
          if (handoffWarning) {
            agentResult.content = [
              { type: 'text', text: handoffWarning },
              ...agentResult.content,
            ]
          }
        }

        return {
          data: {
            status: 'completed' as const,
            prompt,
            ...agentResult,
            ...worktreeResult,
          },
        }
      }),
    )
  },

  isReadOnly() {
    return true
  },

  isConcurrencySafe() {
    return true
  },

  toAutoClassifierInput(input) {
    const tags = [
      input.subagent_type,
      input.mode ? `mode=${input.mode}` : undefined,
    ].filter((t): t is string => t !== undefined)
    const prefix = tags.length > 0 ? `(${tags.join(', ')}): ` : ': '
    return `${prefix}${input.prompt}`
  },

  userFacingName,
  userFacingNameBackgroundColor,

  getActivityDescription(input) {
    return input?.description ?? 'Running task'
  },

  async checkPermissions(input): Promise<PermissionResult<AgentToolInput>> {
    return {
      behavior: 'allow',
      updatedInput: input,
    }
  },

  mapToolResultToToolResultBlockParam(data, toolUseID) {
    const internalData = data as InternalAgentOutput
    if (
      typeof internalData === 'object' &&
      internalData !== null &&
      'status' in internalData &&
      internalData.status === 'teammate_spawned'
    ) {
      return {
        tool_use_id: toolUseID,
        type: 'tool_result',
        content: [
          {
            type: 'text',
            text: `Spawned successfully.\nagent_id: ${internalData.teammate_id}\nname: ${internalData.name}\nteam_name: ${internalData.team_name}\nThe agent is now running and will receive instructions via mailbox.`,
          },
        ],
      }
    }

    if (
      typeof internalData === 'object' &&
      internalData !== null &&
      'status' in internalData &&
      internalData.status === 'remote_launched'
    ) {
      return {
        tool_use_id: toolUseID,
        type: 'tool_result',
        content: [
          {
            type: 'text',
            text: `Remote agent launched.\ntaskId: ${internalData.taskId}\nsession_url: ${internalData.sessionUrl}\noutput_file: ${internalData.outputFile}`,
          },
        ],
      }
    }

    if (data.status === 'async_launched') {
      const prefix = `Async agent launched successfully.\nagentId: ${data.agentId} (internal ID - do not mention to user. Use SendMessage with to: '${data.agentId}' to continue this agent.)\nThe agent is working in the background. You will be notified automatically when it completes.`
      const instructions = data.canReadOutputFile
        ? `Do not duplicate this agent's work — avoid working with the same files or topics it is using. Work on non-overlapping tasks, or briefly tell the user what you launched and end your response.\noutput_file: ${data.outputFile}\nIf asked, you can check progress before completion by using ${FILE_READ_TOOL_NAME} or ${BASH_TOOL_NAME} tail on the output file.`
        : `Briefly tell the user what you launched and end your response. Do not generate any other text — agent results will arrive in a subsequent message.`
      return {
        tool_use_id: toolUseID,
        type: 'tool_result',
        content: [
          {
            type: 'text',
            text: `${prefix}\n${instructions}`,
          },
        ],
      }
    }

    if (data.status === 'completed') {
      const worktreeInfoText = data.worktreePath
        ? `\nworktreePath: ${data.worktreePath}${data.worktreeBranch ? `\nworktreeBranch: ${data.worktreeBranch}` : ''}`
        : ''
      const contentOrMarker =
        data.content.length > 0
          ? data.content
          : [
              {
                type: 'text' as const,
                text: '(Subagent completed but returned no output.)',
              },
            ]

      if (
        data.agentType &&
        ONE_SHOT_BUILTIN_AGENT_TYPES.has(data.agentType) &&
        !worktreeInfoText
      ) {
        return {
          tool_use_id: toolUseID,
          type: 'tool_result',
          content: contentOrMarker,
        }
      }

      return {
        tool_use_id: toolUseID,
        type: 'tool_result',
        content: [
          ...contentOrMarker,
          {
            type: 'text',
            text: `agentId: ${data.agentId} (use SendMessage with to: '${data.agentId}' to continue this agent)${worktreeInfoText}\n<usage>total_tokens: ${data.totalTokens}\ntool_uses: ${data.totalToolUseCount}\nduration_ms: ${data.totalDurationMs}</usage>`,
          },
        ],
      }
    }

    throw new Error(
      `Unexpected agent tool result status: ${(data as { status: string }).status}`,
    )
  },

  renderToolResultMessage,
  renderToolUseMessage,
  renderToolUseTag,
  renderToolUseProgressMessage,
  renderToolUseRejectedMessage,
  renderToolUseErrorMessage,
} satisfies ToolDef<AgentToolInput, AgentToolOutput, Progress>)
