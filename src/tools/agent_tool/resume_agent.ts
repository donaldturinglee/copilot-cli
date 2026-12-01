/**
 * Cross-stop subagent resumption (`resumeAgentForeground`, `resumeAgentBackground`)
 * and `registerTeammateSpawner` extension hook so Step 9.3 Swarm can register
 * `team_name` + `name` teammate spawning without circular dependencies.
 */

import { promises as fsp } from 'fs'
import { getSdkAgentProgressSummariesEnabled } from '../../bootstrap/state.js'
import { getSystemPrompt } from '../../constants/prompts.js'
import type { QueryDeps } from '../../query/deps.js'
import { registerAsyncAgent } from '../../tasks/local_agent_task/local_agent_task.js'
import type { Tools, ToolUseContext } from '../../tool.js'
import { assembleToolPool } from '../../tools.js'
import type { CanUseToolFn } from '../../types/forward.js'
import { asAgentId } from '../../types/ids.js'
import type { Message } from '../../types/message.js'
import type { PermissionMode } from '../../types/permissions.js'
import { runWithAgentContext } from '../../utilities/agent_context.js'
import { runWithCwdOverride } from '../../utilities/cwd.js'
import { logForDebugging } from '../../utilities/debug.js'
import { isEnvTruthy } from '../../utilities/env_utils.js'
import {
  createUserMessage,
  filterUnresolvedToolUses,
} from '../../utilities/messages.js'
import { getQuerySourceForAgent } from '../../utilities/prompt_category.js'
import {
  buildEffectiveSystemPrompt,
  type SystemPrompt,
} from '../../utilities/system_prompt.js'
import { getTaskOutputPath } from '../../utilities/task/disk_output.js'
import { getParentSessionId } from '../../utilities/teammate.js'
import {
  type AgentToolResult,
  finalizeAgentTool,
  getAgentModel,
  getAgentTranscript,
  readAgentMetadata,
  reconstructForSubagentResume,
  runAsyncAgentLifecycle,
} from './agent_tool_utils.js'
import { GENERAL_PURPOSE_AGENT } from './built_in/general_purpose_agent.js'
import { getBuiltInAgents } from './built_in_agents.js'
import { FORK_AGENT, isForkSubagentEnabled } from './fork_subagent.js'
import { type AgentDefinition, isBuiltInAgent } from './load_agents_dir.js'
import { runAgent } from './run_agent.js'

// =============================================================================
// Pluggable Swarm Teammate Spawner Hook (Step 9.3 Integration Point)
// =============================================================================

export interface TeammateSpawnParams {
  name: string
  prompt: string
  description: string
  team_name: string
  use_splitpane?: boolean
  plan_mode_required?: boolean
  model?: string
  agent_type?: string
  invokingRequestId?: string
}

export interface TeammateSpawnData {
  teammate_id: string
  agent_id: string
  agent_type?: string
  model?: string
  name: string
  color?: string
  tmux_session_name: string
  tmux_window_name: string
  tmux_pane_id: string
  team_name?: string
  is_splitpane?: boolean
  plan_mode_required?: boolean
}

export type TeammateSpawnerFn = (
  params: TeammateSpawnParams,
  context: ToolUseContext,
) => Promise<{ data: TeammateSpawnData }>

let registeredTeammateSpawner: TeammateSpawnerFn | null = null

/**
 * Registers the Swarm teammate spawner implementation (`Step 9.3`) so `AgentTool`
 * can spawn named teammates (`team_name` + `name`) without circular imports.
 */
export function registerTeammateSpawner(
  spawner: TeammateSpawnerFn | null,
): void {
  registeredTeammateSpawner = spawner
}

export function getTeammateSpawner(): TeammateSpawnerFn | null {
  return registeredTeammateSpawner
}

// =============================================================================
// Shared Resumption Preparation
// =============================================================================

function filterResumedMessages(messages: readonly Message[]): Message[] {
  const paired = filterUnresolvedToolUses(messages)
  return paired.filter(msg => {
    if (msg.type !== 'assistant') return true
    return msg.message.content.some(block => {
      if (block.type === 'text') {
        return block.text.trim().length > 0
      }
      if (block.type === 'thinking' || block.type === 'redacted_thinking') {
        return false
      }
      return true
    })
  })
}

async function prepareAgentResumption({
  agentId,
  prompt,
  toolUseContext,
  canUseTool,
  isAsync,
  deps,
}: {
  agentId: string
  prompt: string
  toolUseContext: ToolUseContext
  canUseTool: CanUseToolFn
  isAsync: boolean
  deps?: QueryDeps
}): Promise<{
  selectedAgent: AgentDefinition
  uiDescription: string
  resumedWorktreePath: string | undefined
  resumedWorktreeBranch: string | undefined
  resolvedAgentModel: string
  runAgentParams: Parameters<typeof runAgent>[0]
}> {
  const appState = toolUseContext.getAppState?.()
  const permissionMode: PermissionMode =
    appState?.toolPermissionContext.mode ?? 'default'

  const [transcript, meta] = await Promise.all([
    getAgentTranscript(asAgentId(agentId)),
    readAgentMetadata(asAgentId(agentId)),
  ])
  if (!transcript) {
    throw new Error(`No transcript found for agent ID: ${agentId}`)
  }

  const resumedMessages = filterResumedMessages(transcript.messages)
  const resumedReplacementState = reconstructForSubagentResume(
    toolUseContext.contentReplacementState,
    resumedMessages,
    transcript.contentReplacements,
  )

  const resumedWorktreePath = meta?.worktreePath
    ? await fsp.stat(meta.worktreePath).then(
        s => (s.isDirectory() ? meta.worktreePath : undefined),
        () => {
          logForDebugging(
            `Resumed worktree ${meta.worktreePath} no longer exists; falling back to parent cwd`,
          )
          return undefined
        },
      )
    : undefined

  if (resumedWorktreePath) {
    const now = new Date()
    await fsp.utimes(resumedWorktreePath, now, now).catch(() => {})
  }

  const optActive = toolUseContext.options?.agentDefinitions?.activeAgents
  const appActive = appState?.agentDefinitions.activeAgents
  const activeAgents = (
    optActive && optActive.length > 0
      ? optActive
      : appActive && appActive.length > 0
        ? appActive
        : getBuiltInAgents()
  ) as readonly AgentDefinition[]

  let selectedAgent: AgentDefinition
  let isResumedFork = false
  if (meta?.agentType === FORK_AGENT.agentType) {
    selectedAgent = FORK_AGENT
    isResumedFork = true
  } else if (meta?.agentType) {
    selectedAgent =
      activeAgents.find(a => a.agentType === meta.agentType) ??
      GENERAL_PURPOSE_AGENT
  } else {
    selectedAgent = GENERAL_PURPOSE_AGENT
  }

  const uiDescription = meta?.description ?? '(resumed)'

  let forkParentSystemPrompt: SystemPrompt | undefined
  if (isResumedFork) {
    const existingRendered = toolUseContext.options?.renderedSystemPrompt as
      | SystemPrompt
      | undefined
    if (existingRendered) {
      forkParentSystemPrompt = existingRendered
    } else {
      const additionalWorkingDirectories = appState
        ? Array.from(
            appState.toolPermissionContext.additionalWorkingDirectories.keys(),
          )
        : []
      const defaultSystemPrompt = await getSystemPrompt(
        toolUseContext.options?.tools ?? [],
        toolUseContext.options?.mainLoopModel ?? 'sonnet',
        additionalWorkingDirectories,
        appState?.mcp.clients ?? [],
      )
      forkParentSystemPrompt = buildEffectiveSystemPrompt({
        defaultSystemPrompt,
        customSystemPrompt: toolUseContext.options?.customSystemPrompt as
          | string
          | undefined,
        appendSystemPrompt: toolUseContext.options?.appendSystemPrompt as
          | string
          | undefined,
      })
    }
  }

  const resolvedAgentModel = getAgentModel(
    selectedAgent.model,
    toolUseContext.options?.mainLoopModel ?? appState?.mainLoopModel ?? 'sonnet',
    undefined,
    permissionMode,
  )

  const workerTools: Tools = isResumedFork
    ? (toolUseContext.options?.tools ?? [])
    : appState
      ? assembleToolPool(
          {
            ...appState.toolPermissionContext,
            mode: selectedAgent.permissionMode ?? 'acceptEdits',
          },
          appState.mcp.tools as unknown as readonly import('../../tool.js').AnyTool[],
        )
      : (toolUseContext.options?.tools ?? [])

  const runAgentParams: Parameters<typeof runAgent>[0] = {
    agentDefinition: selectedAgent,
    promptMessages: [
      ...resumedMessages,
      createUserMessage({ content: prompt }),
    ],
    toolUseContext,
    canUseTool,
    isAsync,
    querySource: getQuerySourceForAgent(
      selectedAgent.agentType,
      isBuiltInAgent(selectedAgent),
    ),
    override: isResumedFork
      ? { systemPrompt: forkParentSystemPrompt }
      : undefined,
    availableTools: workerTools,
    forkContextMessages: undefined,
    ...(isResumedFork ? { useExactTools: true } : {}),
    worktreePath: resumedWorktreePath,
    worktreeBranch: resumedWorktreePath ? meta?.worktreeBranch : undefined,
    description: meta?.description,
    contentReplacementState: resumedReplacementState,
    deps,
  }

  return {
    selectedAgent,
    uiDescription,
    resumedWorktreePath,
    resumedWorktreeBranch: resumedWorktreePath ? meta?.worktreeBranch : undefined,
    resolvedAgentModel,
    runAgentParams,
  }
}

// =============================================================================
// Foreground & Background Subagent Resumption
// =============================================================================

export interface ResumeAgentResult {
  agentId: string
  description: string
  outputFile: string
}

export interface ResumeAgentForegroundResult extends AgentToolResult {
  worktreePath?: string
  worktreeBranch?: string
}

/**
 * Resumes a previously stopped subagent synchronously in the foreground,
 * preserving its recorded sidechain transcript, content replacement state, and
 * isolated worktree directory (if still present).
 */
export async function resumeAgentForeground({
  agentId,
  prompt,
  toolUseContext,
  canUseTool,
  invokingRequestId,
  deps,
}: {
  agentId: string
  prompt: string
  toolUseContext: ToolUseContext
  canUseTool: CanUseToolFn
  invokingRequestId?: string
  deps?: QueryDeps
}): Promise<ResumeAgentForegroundResult> {
  const startTime = Date.now()
  const {
    selectedAgent,
    resumedWorktreePath,
    resumedWorktreeBranch,
    resolvedAgentModel,
    runAgentParams,
  } = await prepareAgentResumption({
    agentId,
    prompt,
    toolUseContext,
    canUseTool,
    isAsync: false,
    deps,
  })

  const syncAgentContext = {
    agentId,
    parentSessionId: getParentSessionId(),
    agentType: 'subagent' as const,
    subagentName: selectedAgent.agentType,
    isBuiltIn: isBuiltInAgent(selectedAgent),
    invokingRequestId,
    invocationKind: 'resume' as const,
    invocationEmitted: false,
  }

  const wrapWithCwd = <T>(fn: () => T): T =>
    resumedWorktreePath ? runWithCwdOverride(resumedWorktreePath, fn) : fn()

  return runWithAgentContext(syncAgentContext, () =>
    wrapWithCwd(async () => {
      const collected: Message[] = []
      for await (const msg of runAgent({
        ...runAgentParams,
        override: {
          ...runAgentParams.override,
          agentId: asAgentId(agentId),
        },
      })) {
        collected.push(msg)
      }

      const finalized = finalizeAgentTool(collected, agentId, {
        prompt,
        resolvedAgentModel,
        isBuiltInAgent: isBuiltInAgent(selectedAgent),
        startTime,
        agentType: selectedAgent.agentType,
        isAsync: false,
      })

      return {
        ...finalized,
        ...(resumedWorktreePath ? { worktreePath: resumedWorktreePath } : {}),
        ...(resumedWorktreeBranch
          ? { worktreeBranch: resumedWorktreeBranch }
          : {}),
      }
    }),
  )
}

/**
 * Resumes a previously stopped subagent asynchronously as a background
 * `LocalAgentTask`, enqueueing a `<task-notification>` upon completion.
 */
export async function resumeAgentBackground({
  agentId,
  prompt,
  toolUseContext,
  canUseTool,
  invokingRequestId,
  deps,
}: {
  agentId: string
  prompt: string
  toolUseContext: ToolUseContext
  canUseTool: CanUseToolFn
  invokingRequestId?: string
  deps?: QueryDeps
}): Promise<ResumeAgentResult> {
  const startTime = Date.now()
  const rootSetAppState =
    (toolUseContext.setAppStateForTasks as
      | Parameters<typeof registerAsyncAgent>[0]['setAppState']
      | undefined) ?? toolUseContext.setAppState

  if (!rootSetAppState) {
    throw new Error(
      'Cannot resume agent in background without AppState store setter.',
    )
  }

  const {
    selectedAgent,
    uiDescription,
    resumedWorktreePath,
    resumedWorktreeBranch,
    resolvedAgentModel,
    runAgentParams,
  } = await prepareAgentResumption({
    agentId,
    prompt,
    toolUseContext,
    canUseTool,
    isAsync: true,
    deps,
  })

  const contextToolUseId =
    typeof toolUseContext.toolUseId === 'string'
      ? toolUseContext.toolUseId
      : undefined
  const agentBackgroundTask = registerAsyncAgent({
    agentId,
    description: uiDescription,
    prompt,
    selectedAgent,
    setAppState: rootSetAppState,
    toolUseId: contextToolUseId,
  })

  const metadata = {
    prompt,
    resolvedAgentModel,
    isBuiltInAgent: isBuiltInAgent(selectedAgent),
    startTime,
    agentType: selectedAgent.agentType,
    isAsync: true,
  }

  const asyncAgentContext = {
    agentId,
    parentSessionId: getParentSessionId(),
    agentType: 'subagent' as const,
    subagentName: selectedAgent.agentType,
    isBuiltIn: isBuiltInAgent(selectedAgent),
    invokingRequestId,
    invocationKind: 'resume' as const,
    invocationEmitted: false,
  }

  const isCoordinator =
    isEnvTruthy(process.env.COPILOT_CLI_COORDINATOR_MODE) ||
    isEnvTruthy(process.env.CLAUDE_CODE_COORDINATOR_MODE)

  const wrapWithCwd = <T>(fn: () => T): T =>
    resumedWorktreePath ? runWithCwdOverride(resumedWorktreePath, fn) : fn()

  void runWithAgentContext(asyncAgentContext, () =>
    wrapWithCwd(() =>
      runAsyncAgentLifecycle({
        taskId: agentBackgroundTask.agentId,
        abortController: agentBackgroundTask.abortController!,
        makeStream: onCacheSafeParams =>
          runAgent({
            ...runAgentParams,
            override: {
              ...runAgentParams.override,
              agentId: asAgentId(agentBackgroundTask.agentId),
              abortController: agentBackgroundTask.abortController!,
            },
            onCacheSafeParams,
          }),
        metadata,
        description: uiDescription,
        toolUseContext,
        rootSetAppState,
        agentIdForCleanup: agentId,
        enableSummarization:
          isCoordinator ||
          isForkSubagentEnabled() ||
          getSdkAgentProgressSummariesEnabled(),
        toolUseId: contextToolUseId,
        getWorktreeResult: async () => ({
          ...(resumedWorktreePath ? { worktreePath: resumedWorktreePath } : {}),
          ...(resumedWorktreeBranch
            ? { worktreeBranch: resumedWorktreeBranch }
            : {}),
        }),
        deps,
      }),
    ),
  )

  return {
    agentId,
    description: uiDescription,
    outputFile: getTaskOutputPath(agentId),
  }
}
