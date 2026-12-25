/**
 * Subagent turn runner (`runAgent`), isolated Git worktree lifecycle
 * (`createIsolatedAgentWorktree` / `cleanupIsolatedAgentWorktree`), frontmatter
 * hook & skill & MCP server initialization, and `SubagentStart` / `SubagentStop`
 * hook execution.
 */

import uniqBy from 'lodash-es/uniqBy.js'
import {
  getCwdState,
  getProjectRoot,
  getSessionId,
  setCwdState,
} from '../../bootstrap/state.js'
import { findCommandByName, getCommands } from '../../commands.js'
import {
  DEFAULT_AGENT_PROMPT,
  enhanceSystemPromptWithEnvDetails,
} from '../../constants/prompts.js'
import type { QuerySource } from '../../constants/query_source.js'
import { getSystemContext, getUserContext } from '../../context.js'
import { query } from '../../query.js'
import type { QueryDeps } from '../../query/deps.js'
import { getFeatureValueCachedMayBeStale } from '../../services/analytics/growthbook.js'
import {
  connectToServer,
  fetchToolsForClient,
} from '../../services/mcp/client.js'
import { getMcpConfigByName } from '../../services/mcp/config.js'
import type {
  McpServerConnection,
  ScopedMcpServerConfig,
} from '../../services/mcp/types.js'
import type { HooksSettings } from '../../schemas/hooks.js'
import type { AppState } from '../../state/app_state_store.js'
import { killShellTasksForAgent } from '../../tasks/local_shell_task/kill_shell_tasks.js'
import {
  type AnyTool,
  type FileStateCacheLike,
  type Tools,
  type ToolUseContext,
} from '../../tool.js'
import type { Command, PromptCommand } from '../../types/command.js'
import type { CanUseToolFn } from '../../types/forward.js'
import type { HookEvent } from '../../types/hooks.js'
import { type AgentId, asAgentId } from '../../types/ids.js'
import type {
  AssistantMessage,
  Message,
  ProgressMessage,
  RequestStartEvent,
  StreamEvent,
  SystemCompactBoundaryMessage,
  TombstoneMessage,
  ToolUseSummaryMessage,
  UserMessage,
} from '../../types/message.js'
import type { PermissionMode } from '../../types/permissions.js'
import { createAgentId } from '../../utilities/agent_id.js'
import { createAttachmentMessage } from '../../utilities/attachments.js'
import { getCwd, runWithCwdOverride } from '../../utilities/cwd.js'
import { logForDebugging } from '../../utilities/debug.js'
import { AbortError } from '../../utilities/errors.js'
import { isFeatureEnabled } from '../../utilities/feature_flags.js'
import {
  cloneFileStateCache,
  createFileStateCacheWithSizeLimit,
  FileStateCache,
  READ_FILE_STATE_CACHE_SIZE,
} from '../../utilities/file_state_cache.js'
import {
  type CacheSafeParams,
  createSubagentContext,
} from '../../utilities/forked_agent.js'
import {
  executeStopHooks,
  executeSubagentStartHooks,
  executeWorktreeCreateHooks,
  executeWorktreeRemoveHooks,
} from '../../utilities/hooks.js'
import type { SessionHookEntry } from '../../utilities/hooks/session_hooks.js'
import {
  createUserMessage,
  getAssistantMessageText,
  getLastAssistantMessage,
} from '../../utilities/messages.js'
import type { ModelAlias } from '../../utilities/model/aliases.js'
import {
  isRestrictedToPluginOnly,
  isSourceAdminTrusted,
} from '../../utilities/settings/plugin_only_policy.js'
import {
  asSystemPrompt,
  type SystemPrompt,
} from '../../utilities/system_prompt_type.js'
import type { ContentReplacementState } from '../../utilities/tool_result_storage.js'
import {
  checkWorktreeChanges,
  cleanupWorktree,
  createWorktreeForSession,
  getCurrentWorktreeSession,
  restoreWorktreeSession,
  type WorktreeSession,
} from '../../utilities/worktree.js'
import {
  getAgentModel,
  recordSidechainTranscript,
  resolveAgentTools,
  writeAgentMetadata,
} from './agent_tool_utils.js'
import { type AgentDefinition, isBuiltInAgent } from './load_agents_dir.js'

// =============================================================================
// Serialized Git Worktree Isolation (Zero Parent CWD Mutation)
// =============================================================================

export interface IsolatedAgentWorktree {
  worktreePath: string
  worktreeBranch?: string
  session?: WorktreeSession
  hookBased: boolean
}

export interface IsolatedWorktreeCleanupResult {
  worktreePath?: string
  worktreeBranch?: string
}

let worktreeStateLock: Promise<void> = Promise.resolve()

async function withWorktreeGlobalStateLock<T>(fn: () => Promise<T>): Promise<T> {
  const prev = worktreeStateLock
  let release!: () => void
  worktreeStateLock = new Promise<void>(resolve => {
    release = resolve
  })
  await prev
  try {
    return await fn()
  } finally {
    release()
  }
}

/**
 * Creates an isolated Git worktree for a subagent without mutating the parent
 * process CWD, `getCwdState()`, or `getCurrentWorktreeSession()`.
 */
export async function createIsolatedAgentWorktree(
  slug: string,
  options?: {
    cwd?: string
    permissionMode?: PermissionMode
    toolUseContext?: ToolUseContext
  },
): Promise<IsolatedAgentWorktree> {
  const baseCwd = options?.cwd ?? getCwd()

  const hookResult = await executeWorktreeCreateHooks({
    name: slug,
    permissionMode: options?.permissionMode,
    toolUseContext: options?.toolUseContext,
  })
  if (hookResult.worktreePath) {
    return {
      worktreePath: hookResult.worktreePath,
      hookBased: true,
    }
  }

  const session = await withWorktreeGlobalStateLock(async () => {
    const savedSession = getCurrentWorktreeSession()
    const savedCwd = getCwdState()
    try {
      return await createWorktreeForSession(slug, baseCwd)
    } finally {
      restoreWorktreeSession(savedSession)
      setCwdState(savedCwd)
    }
  })

  return {
    worktreePath: session.worktreePath,
    worktreeBranch: session.worktreeBranch,
    session,
    hookBased: false,
  }
}

/**
 * Inspects an isolated subagent worktree on exit:
 * - If clean (no uncommitted/untracked files and no unmerged commits), auto-removes
 *   the worktree directory and deletes its temporary branch, returning `{}`.
 * - If dirty or containing commits, preserves the isolated branch and worktree
 *   directory intact and returns `{ worktreePath, worktreeBranch }`.
 */
export async function cleanupIsolatedAgentWorktree(
  handle: IsolatedAgentWorktree,
  options?: {
    permissionMode?: PermissionMode
    toolUseContext?: ToolUseContext
  },
): Promise<IsolatedWorktreeCleanupResult> {
  if (handle.hookBased || !handle.session) {
    logForDebugging(`Hook-based agent worktree kept at: ${handle.worktreePath}`)
    return {
      worktreePath: handle.worktreePath,
      ...(handle.worktreeBranch ? { worktreeBranch: handle.worktreeBranch } : {}),
    }
  }

  const session = handle.session
  const changes = await checkWorktreeChanges(session)
  if (!changes.hasChanges) {
    await executeWorktreeRemoveHooks({
      worktreePath: session.worktreePath,
      permissionMode: options?.permissionMode,
      toolUseContext: options?.toolUseContext,
    })

    await withWorktreeGlobalStateLock(async () => {
      const savedSession = getCurrentWorktreeSession()
      const savedCwd = getCwdState()
      try {
        restoreWorktreeSession(session)
        await cleanupWorktree()
      } finally {
        restoreWorktreeSession(savedSession)
        setCwdState(savedCwd)
      }
    })

    return {}
  }

  logForDebugging(
    `Agent worktree has changes (${changes.uncommittedFiles} uncommitted, ${changes.unmergedCommits} commits), keeping: ${session.worktreePath}`,
  )
  return {
    worktreePath: session.worktreePath,
    worktreeBranch: session.worktreeBranch,
  }
}

// =============================================================================
// Agent-Specific MCP Server Initialization
// =============================================================================

async function initializeAgentMcpServers(
  agentDefinition: AgentDefinition,
  parentClients: readonly McpServerConnection[],
): Promise<{
  clients: McpServerConnection[]
  tools: AnyTool[]
  cleanup: () => Promise<void>
}> {
  if (!agentDefinition.mcpServers?.length) {
    return {
      clients: [...parentClients],
      tools: [],
      cleanup: async () => {},
    }
  }

  const agentIsAdminTrusted = isSourceAdminTrusted(agentDefinition.source)
  if (isRestrictedToPluginOnly('mcp') && !agentIsAdminTrusted) {
    logForDebugging(
      `[Agent: ${agentDefinition.agentType}] Skipping MCP servers: strictPluginOnlyCustomization locks MCP to plugin-only (agent source: ${agentDefinition.source})`,
    )
    return {
      clients: [...parentClients],
      tools: [],
      cleanup: async () => {},
    }
  }

  const agentClients: McpServerConnection[] = []
  const newlyCreatedClients: McpServerConnection[] = []
  const agentTools: AnyTool[] = []

  for (const spec of agentDefinition.mcpServers) {
    let config: ScopedMcpServerConfig | undefined
    let name: string
    let isNewlyCreated = false

    if (typeof spec === 'string') {
      name = spec
      config = getMcpConfigByName(spec)
      if (!config) {
        logForDebugging(
          `[Agent: ${agentDefinition.agentType}] MCP server not found: ${spec}`,
          { level: 'warn' },
        )
        continue
      }
    } else {
      const entries = Object.entries(spec)
      if (entries.length !== 1) {
        logForDebugging(
          `[Agent: ${agentDefinition.agentType}] Invalid MCP server spec: expected exactly one key`,
          { level: 'warn' },
        )
        continue
      }
      const [serverName, serverConfig] = entries[0]!
      name = serverName
      config = {
        ...serverConfig,
        scope: 'dynamic',
      } as ScopedMcpServerConfig
      isNewlyCreated = true
    }

    const client = await connectToServer(name, config)
    agentClients.push(client)
    if (isNewlyCreated) {
      newlyCreatedClients.push(client)
    }

    if (client.type === 'connected') {
      const tools = await fetchToolsForClient(client)
      agentTools.push(...tools)
      logForDebugging(
        `[Agent: ${agentDefinition.agentType}] Connected to MCP server '${name}' with ${tools.length} tools`,
      )
    } else {
      logForDebugging(
        `[Agent: ${agentDefinition.agentType}] Failed to connect to MCP server '${name}': ${client.type}`,
        { level: 'warn' },
      )
    }
  }

  const cleanup = async (): Promise<void> => {
    for (const client of newlyCreatedClients) {
      if (client.type === 'connected') {
        try {
          await client.cleanup()
        } catch (error) {
          logForDebugging(
            `[Agent: ${agentDefinition.agentType}] Error cleaning up MCP server '${client.name}': ${error}`,
            { level: 'warn' },
          )
        }
      }
    }
  }

  return {
    clients: [...parentClients, ...agentClients],
    tools: agentTools,
    cleanup,
  }
}

// =============================================================================
// Frontmatter Hooks Merging (Isolated Per-Subagent SessionHooks View)
// =============================================================================

interface SessionHooksBucketShape {
  hooks: Partial<Record<HookEvent, SessionHookEntry[]>>
}

function buildAgentSessionHooksMap(
  baseMap: Map<string, unknown>,
  sessionId: string,
  agentId: string,
  frontmatterHooks: HooksSettings,
): Map<string, unknown> {
  const existingRaw = baseMap.get(sessionId)
  const existingHooks: Partial<Record<HookEvent, SessionHookEntry[]>> =
    existingRaw &&
    typeof existingRaw === 'object' &&
    'hooks' in existingRaw &&
    typeof (existingRaw as SessionHooksBucketShape).hooks === 'object'
      ? { ...(existingRaw as SessionHooksBucketShape).hooks }
      : {}

  const agentHooksOnly: Partial<Record<HookEvent, SessionHookEntry[]>> = {}

  for (const [rawEvent, matchers] of Object.entries(frontmatterHooks)) {
    if (!matchers || matchers.length === 0) continue
    // Convert Stop -> SubagentStop for subagent frontmatter hooks
    const event: HookEvent =
      rawEvent === 'Stop' ? 'SubagentStop' : (rawEvent as HookEvent)
    const convertedEntries: SessionHookEntry[] = matchers.map(m => ({
      matcher: m.matcher ?? '*',
      hooks: m.hooks.map(hook => ({ hook })),
    }))
    existingHooks[event] = [
      ...(existingHooks[event] ?? []),
      ...convertedEntries,
    ]
    agentHooksOnly[event] = [
      ...(agentHooksOnly[event] ?? []),
      ...convertedEntries,
    ]
  }

  const nextMap = new Map(baseMap)
  nextMap.set(sessionId, { hooks: existingHooks })
  nextMap.set(agentId, { hooks: agentHooksOnly })
  return nextMap
}

// =============================================================================
// Message & System Prompt Helpers
// =============================================================================

type QueryYieldedEvent =
  | StreamEvent
  | RequestStartEvent
  | Message
  | ToolUseSummaryMessage
  | TombstoneMessage

function isRecordableMessage(
  msg: QueryYieldedEvent,
): msg is
  | AssistantMessage
  | UserMessage
  | ProgressMessage
  | SystemCompactBoundaryMessage {
  return (
    msg.type === 'assistant' ||
    msg.type === 'user' ||
    msg.type === 'progress' ||
    (msg.type === 'system' &&
      'subtype' in msg &&
      msg.subtype === 'compact_boundary')
  )
}

/**
 * Filters out assistant messages containing `tool_use` blocks that have no
 * corresponding `tool_result` in `messages` so forked context slices never fail
 * strict API pairing validation.
 */
export function filterIncompleteToolCalls(messages: readonly Message[]): Message[] {
  const toolUseIdsWithResults = new Set<string>()

  for (const message of messages) {
    if (message?.type === 'user') {
      const content = message.message.content
      if (Array.isArray(content)) {
        for (const block of content) {
          if (block.type === 'tool_result' && block.tool_use_id) {
            toolUseIdsWithResults.add(block.tool_use_id)
          }
        }
      }
    }
  }

  return messages.filter(message => {
    if (message?.type === 'assistant') {
      const content = message.message.content
      if (Array.isArray(content)) {
        const hasIncompleteToolCall = content.some(
          block =>
            block.type === 'tool_use' &&
            Boolean(block.id) &&
            !toolUseIdsWithResults.has(block.id),
        )
        return !hasIncompleteToolCall
      }
    }
    return true
  })
}

async function getAgentSystemPrompt(
  agentDefinition: AgentDefinition,
  toolUseContext: ToolUseContext,
  resolvedAgentModel: string,
  additionalWorkingDirectories: readonly string[],
): Promise<string[]> {
  try {
    const agentPrompt = agentDefinition.getSystemPrompt({ toolUseContext })
    const enhanced = await enhanceSystemPromptWithEnvDetails(
      agentPrompt,
      resolvedAgentModel,
      additionalWorkingDirectories,
    )
    return [enhanced]
  } catch {
    const fallback = await enhanceSystemPromptWithEnvDetails(
      DEFAULT_AGENT_PROMPT,
      resolvedAgentModel,
      additionalWorkingDirectories,
    )
    return [fallback]
  }
}

function resolveSkillCommand(
  skillName: string,
  allCommands: readonly Command[],
  agentDefinition: AgentDefinition,
): (Command & PromptCommand) | null {
  const direct = findCommandByName(skillName, allCommands)
  if (direct && direct.type === 'prompt') {
    return direct
  }

  const pluginPrefix = agentDefinition.agentType.split(':')[0]
  if (pluginPrefix) {
    const qualified = findCommandByName(`${pluginPrefix}:${skillName}`, allCommands)
    if (qualified && qualified.type === 'prompt') {
      return qualified
    }
  }

  const suffix = `:${skillName}`
  const suffixMatch = allCommands.find(
    (cmd): cmd is Command & PromptCommand =>
      cmd.type === 'prompt' && cmd.name.endsWith(suffix),
  )
  return suffixMatch ?? null
}

function cloneParentReadFileState(
  readFileState: FileStateCacheLike | undefined,
): FileStateCache {
  if (readFileState instanceof FileStateCache) {
    return cloneFileStateCache(readFileState)
  }
  const cache = createFileStateCacheWithSizeLimit(
    undefined,
    READ_FILE_STATE_CACHE_SIZE,
  )
  if (readFileState) {
    for (const [key, value] of readFileState.entries()) {
      cache.set(key, { ...value })
    }
  }
  return cache
}

// =============================================================================
// Subagent Turn Runner (`runAgent`)
// =============================================================================

export interface RunAgentParams {
  agentDefinition: AgentDefinition
  promptMessages: Message[]
  toolUseContext: ToolUseContext
  canUseTool: CanUseToolFn
  isAsync: boolean
  canShowPermissionPrompts?: boolean
  forkContextMessages?: Message[]
  querySource?: QuerySource
  override?: {
    userContext?: Record<string, string>
    systemContext?: Record<string, string>
    systemPrompt?: SystemPrompt
    abortController?: AbortController
    agentId?: AgentId
  }
  model?: ModelAlias | string
  maxTurns?: number
  preserveToolUseResults?: boolean
  availableTools: Tools
  allowedTools?: string[]
  onCacheSafeParams?: (params: CacheSafeParams) => void
  contentReplacementState?: ContentReplacementState
  useExactTools?: boolean
  isolation?: 'worktree'
  worktreePath?: string
  worktreeBranch?: string
  onWorktreeResult?: (result: IsolatedWorktreeCleanupResult) => void
  description?: string
  onQueryProgress?: () => void
  isCoordinator?: boolean
  allowAgentTool?: boolean
  deps?: QueryDeps
}

async function* runAgentCore(
  params: RunAgentParams,
  effectiveWorktreePath: string | undefined,
  effectiveWorktreeBranch: string | undefined,
  agentId: AgentId,
): AsyncGenerator<Message, void> {
  const {
    agentDefinition,
    promptMessages,
    toolUseContext,
    canUseTool,
    isAsync,
    canShowPermissionPrompts,
    forkContextMessages,
    querySource = `agent:builtin:${agentDefinition.agentType}` as QuerySource,
    override,
    model,
    maxTurns,
    availableTools,
    allowedTools,
    onCacheSafeParams,
    contentReplacementState,
    useExactTools,
    description,
    onQueryProgress,
    isCoordinator,
    allowAgentTool,
    deps,
  } = params

  const appState = toolUseContext.getAppState?.()
  const permissionMode = appState?.toolPermissionContext.mode ?? 'default'
  const rootSetAppState =
    (toolUseContext.setAppStateForTasks as
      | ((updater: (prev: AppState) => AppState) => void)
      | undefined) ?? toolUseContext.setAppState

  const resolvedAgentModel = getAgentModel(
    agentDefinition.model,
    toolUseContext.options?.mainLoopModel ?? appState?.mainLoopModel ?? 'sonnet',
    model,
    permissionMode,
  )

  const contextMessages: Message[] = forkContextMessages
    ? filterIncompleteToolCalls(forkContextMessages)
    : []
  const initialMessages: Message[] = [...contextMessages, ...promptMessages]

  const agentReadFileState =
    forkContextMessages !== undefined
      ? cloneParentReadFileState(toolUseContext.readFileState)
      : createFileStateCacheWithSizeLimit(undefined, READ_FILE_STATE_CACHE_SIZE)

  const [baseUserContext, baseSystemContext] = await Promise.all([
    override?.userContext ?? getUserContext(),
    override?.systemContext ?? getSystemContext(),
  ])

  const shouldOmitClaudeMd =
    Boolean(agentDefinition.omitClaudeMd) &&
    !override?.userContext &&
    getFeatureValueCachedMayBeStale('copilot_slim_subagent_claudemd', true)
  const { claudeMd: _omittedClaudeMd, ...userContextNoClaudeMd } =
    baseUserContext
  const resolvedUserContext = shouldOmitClaudeMd
    ? userContextNoClaudeMd
    : baseUserContext

  const { gitStatus: _omittedGitStatus, ...systemContextNoGit } =
    baseSystemContext
  const resolvedSystemContext =
    agentDefinition.agentType === 'Explore' ||
    agentDefinition.agentType === 'Plan'
      ? systemContextNoGit
      : baseSystemContext

  const hooksAllowedForThisAgent =
    !isRestrictedToPluginOnly('hooks') ||
    isSourceAdminTrusted(agentDefinition.source)
  const frontmatterHooks =
    agentDefinition.hooks && hooksAllowedForThisAgent
      ? agentDefinition.hooks
      : undefined
  const sessionId = getSessionId()

  const agentPermissionMode = agentDefinition.permissionMode
  const agentGetAppState = appState
    ? (): AppState => {
        const state = toolUseContext.getAppState
          ? toolUseContext.getAppState()
          : appState
        let toolPermissionContext = state.toolPermissionContext

        if (
          agentPermissionMode &&
          state.toolPermissionContext.mode !== 'bypassPermissions' &&
          state.toolPermissionContext.mode !== 'acceptEdits' &&
          !(
            isFeatureEnabled('TRANSCRIPT_CLASSIFIER') &&
            state.toolPermissionContext.mode === 'auto'
          )
        ) {
          toolPermissionContext = {
            ...toolPermissionContext,
            mode: agentPermissionMode,
          }
        }

        const shouldAvoidPrompts =
          canShowPermissionPrompts !== undefined
            ? !canShowPermissionPrompts
            : agentPermissionMode === 'bubble'
              ? false
              : isAsync
        if (shouldAvoidPrompts) {
          toolPermissionContext = {
            ...toolPermissionContext,
            shouldAvoidPermissionPrompts: true,
          }
        }

        if (allowedTools !== undefined) {
          toolPermissionContext = {
            ...toolPermissionContext,
            alwaysAllowRules: {
              ...state.toolPermissionContext.alwaysAllowRules,
              cliArg: state.toolPermissionContext.alwaysAllowRules.cliArg,
              session: [...allowedTools],
            },
          }
        }

        const sessionHooks = frontmatterHooks
          ? buildAgentSessionHooksMap(
              state.sessionHooks,
              sessionId,
              agentId,
              frontmatterHooks,
            )
          : state.sessionHooks

        if (
          toolPermissionContext === state.toolPermissionContext &&
          sessionHooks === state.sessionHooks
        ) {
          return state
        }
        return {
          ...state,
          toolPermissionContext,
          sessionHooks,
        }
      }
    : undefined

  const resolvedTools: AnyTool[] = useExactTools
    ? [...availableTools]
    : resolveAgentTools(agentDefinition, availableTools, isAsync, false, {
        isCoordinator,
        allowAgentTool,
      }).resolvedTools

  const additionalWorkingDirectories = appState
    ? Array.from(appState.toolPermissionContext.additionalWorkingDirectories.keys())
    : []

  const agentSystemPrompt = override?.systemPrompt
    ? override.systemPrompt
    : asSystemPrompt(
        await getAgentSystemPrompt(
          agentDefinition,
          toolUseContext,
          resolvedAgentModel,
          additionalWorkingDirectories,
        ),
      )

  const agentAbortController = override?.abortController
    ? override.abortController
    : isAsync
      ? new AbortController()
      : toolUseContext.abortController

  // Preload frontmatter skills
  const skillsToPreload = agentDefinition.skills ?? []
  if (skillsToPreload.length > 0) {
    const allCommands = await getCommands(effectiveWorktreePath ?? getProjectRoot())
    const validSkills: Array<{
      skillName: string
      skill: Command & PromptCommand
    }> = []

    for (const skillName of skillsToPreload) {
      const skill = resolveSkillCommand(skillName, allCommands, agentDefinition)
      if (!skill) {
        logForDebugging(
          `[Agent: ${agentDefinition.agentType}] Warning: Skill '${skillName}' specified in frontmatter was not found`,
          { level: 'warn' },
        )
        continue
      }
      validSkills.push({ skillName, skill })
    }

    const loaded = await Promise.all(
      validSkills.map(async ({ skillName, skill }) => ({
        skillName,
        skill,
        content: await skill.getPromptForCommand('', toolUseContext),
      })),
    )
    for (const { skillName, skill, content } of loaded) {
      logForDebugging(
        `[Agent: ${agentDefinition.agentType}] Preloaded skill '${skillName}'`,
      )
      const header = `<command-message>${skill.progressMessage || skillName}</command-message>\n<command-name>${skillName}</command-name>`
      initialMessages.push(
        createUserMessage({
          content: [{ type: 'text', text: header }, ...content],
          isMeta: true,
        }),
      )
    }
  }

  // Initialize agent-specific MCP servers
  const parentMcpClients = (toolUseContext.options?.mcpClients ??
    appState?.mcp.clients ??
    []) as readonly McpServerConnection[]
  const {
    clients: mergedMcpClients,
    tools: agentMcpTools,
    cleanup: mcpCleanup,
  } = await initializeAgentMcpServers(agentDefinition, parentMcpClients)

  const allTools: AnyTool[] =
    agentMcpTools.length > 0
      ? uniqBy([...resolvedTools, ...agentMcpTools], 'name')
      : resolvedTools

  const agentOptions: ToolUseContext['options'] = {
    ...toolUseContext.options,
    isNonInteractiveSession: useExactTools
      ? toolUseContext.options?.isNonInteractiveSession
      : isAsync
        ? true
        : (toolUseContext.options?.isNonInteractiveSession ?? false),
    tools: allTools,
    commands: [],
    mainLoopModel: resolvedAgentModel,
    thinkingConfig: useExactTools
      ? toolUseContext.options?.thinkingConfig
      : { type: 'disabled' as const },
    mcpClients: mergedMcpClients,
    ...(useExactTools ? { querySource } : {}),
  }

  const parentWithAgentFields: ToolUseContext = {
    ...toolUseContext,
    options: agentOptions,
    agentId,
    agentType: agentDefinition.agentType,
    messages: initialMessages,
  }

  const agentToolUseContext = createSubagentContext(parentWithAgentFields, {
    agentId,
    readFileState: agentReadFileState as unknown as Map<string, unknown>,
    abortController: agentAbortController,
    shareAbortController: !isAsync && !override?.abortController,
    getAppState: agentGetAppState,
    shareSetAppState: !isAsync,
    contentReplacementState,
  }) as ToolUseContext

  // Execute SubagentStart hooks and inject additional context if returned
  const subagentStartResult = await executeSubagentStartHooks({
    agentId,
    agentType: agentDefinition.agentType,
    permissionMode,
    toolUseContext: agentToolUseContext,
  })
  if (subagentStartResult.additionalContexts.length > 0) {
    initialMessages.push(
      createAttachmentMessage({
        type: 'hook_additional_context',
        content: subagentStartResult.additionalContexts,
        hookName: 'SubagentStart',
      }),
    )
  }

  if (onCacheSafeParams) {
    onCacheSafeParams({
      systemPrompt: agentSystemPrompt,
      userContext: resolvedUserContext,
      systemContext: resolvedSystemContext,
      toolUseContext: agentToolUseContext,
      forkContextMessages: initialMessages,
    })
  }

  await Promise.all([
    recordSidechainTranscript(initialMessages, agentId).catch(err =>
      logForDebugging(`Failed to record sidechain transcript: ${err}`),
    ),
    writeAgentMetadata(agentId, {
      agentType: agentDefinition.agentType,
      ...(effectiveWorktreePath ? { worktreePath: effectiveWorktreePath } : {}),
      ...(effectiveWorktreeBranch
        ? { worktreeBranch: effectiveWorktreeBranch }
        : {}),
      ...(description ? { description } : {}),
    }).catch(err => logForDebugging(`Failed to write agent metadata: ${err}`)),
  ])

  let lastRecordedUuid: string | null = initialMessages.at(-1)?.uuid ?? null
  const yieldedMessages: Message[] = []

  try {
    for await (const message of query({
      messages: initialMessages,
      systemPrompt: agentSystemPrompt,
      userContext: resolvedUserContext,
      systemContext: resolvedSystemContext,
      canUseTool,
      toolUseContext: agentToolUseContext,
      querySource,
      maxTurns: maxTurns ?? agentDefinition.maxTurns,
      deps,
    })) {
      onQueryProgress?.()

      if (message.type === 'stream_event') {
        continue
      }

      if (message.type === 'attachment') {
        if (message.attachment.type === 'max_turns_reached') {
          logForDebugging(
            `[Agent: ${agentDefinition.agentType}] Reached max turns limit (${message.attachment.maxTurns})`,
          )
          break
        }
        yield message
        continue
      }

      if (isRecordableMessage(message)) {
        yieldedMessages.push(message)
        await recordSidechainTranscript(
          [message],
          agentId,
          lastRecordedUuid,
        ).catch(err =>
          logForDebugging(`Failed to record sidechain transcript: ${err}`),
        )
        if (message.type !== 'progress') {
          lastRecordedUuid = message.uuid
        }
        yield message
      }
    }

    // When custom test QueryDeps omit `handleStopHooks`, run `SubagentStop` hooks explicitly
    if (deps && !deps.handleStopHooks && !agentAbortController.signal.aborted) {
      const lastAssistant = getLastAssistantMessage(yieldedMessages)
      const stopResult = await executeStopHooks({
        stopHookActive: false,
        lastAssistantMessage: lastAssistant
          ? getAssistantMessageText(lastAssistant)
          : undefined,
        permissionMode,
        agentId,
        agentType: agentDefinition.agentType,
        toolUseContext: agentToolUseContext,
        messages: [...initialMessages, ...yieldedMessages],
        signal: agentAbortController.signal,
      })
      for (const hookMsg of stopResult.messages) {
        yield hookMsg
      }
    }

    if (agentAbortController.signal.aborted) {
      throw new AbortError()
    }

    if (isBuiltInAgent(agentDefinition) && agentDefinition.callback) {
      agentDefinition.callback()
    }
  } finally {
    await mcpCleanup()
    agentToolUseContext.readFileState?.clear()
    initialMessages.length = 0

    if (rootSetAppState) {
      rootSetAppState(prev => {
        if (!(agentId in prev.todos)) return prev
        const { [agentId]: _removed, ...todos } = prev.todos
        return { ...prev, todos }
      })
      if (toolUseContext.getAppState) {
        killShellTasksForAgent(
          agentId,
          toolUseContext.getAppState,
          rootSetAppState,
        )
      }
    }
  }
}

/**
 * Executes a subagent's multi-turn `query()` loop, optionally creating and
 * cleaning up an isolated Git worktree (`isolation: 'worktree'`) while
 * guaranteeing every step runs inside `runWithCwdOverride` so the parent
 * working directory is never mutated.
 */
export async function* runAgent(
  params: RunAgentParams,
): AsyncGenerator<Message, void> {
  const agentId = params.override?.agentId ?? createAgentId()
  const effectiveIsolation =
    params.isolation ?? params.agentDefinition.isolation
  const permissionMode =
    params.toolUseContext.getAppState?.().toolPermissionContext.mode

  let ownedWorktree: IsolatedAgentWorktree | null = null
  let effectiveWorktreePath = params.worktreePath
  let effectiveWorktreeBranch = params.worktreeBranch

  if (!effectiveWorktreePath && effectiveIsolation === 'worktree') {
    const slug = `agent-${String(agentId).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 12) || 'subagent'}`
    ownedWorktree = await createIsolatedAgentWorktree(slug, {
      permissionMode,
      toolUseContext: params.toolUseContext,
    })
    effectiveWorktreePath = ownedWorktree.worktreePath
    effectiveWorktreeBranch = ownedWorktree.worktreeBranch
  }

  const runStepInCwd = <T>(fn: () => Promise<T>): Promise<T> =>
    effectiveWorktreePath
      ? runWithCwdOverride(effectiveWorktreePath, fn)
      : fn()

  const innerGenerator = runAgentCore(
    params,
    effectiveWorktreePath,
    effectiveWorktreeBranch,
    agentId,
  )
  const iterator = innerGenerator[Symbol.asyncIterator]()

  try {
    while (true) {
      const next = await runStepInCwd(() => iterator.next())
      if (next.done) {
        break
      }
      yield next.value
    }
  } finally {
    await runStepInCwd(async () => {
      if (iterator.return) {
        await iterator.return()
      }
    })
    if (ownedWorktree) {
      const cleanupResult = await cleanupIsolatedAgentWorktree(ownedWorktree, {
        permissionMode,
        toolUseContext: params.toolUseContext,
      })
      if (!cleanupResult.worktreePath) {
        await writeAgentMetadata(agentId, {
          agentType: params.agentDefinition.agentType,
          ...(params.description ? { description: params.description } : {}),
        }).catch(() => {})
      }
      params.onWorktreeResult?.(cleanupResult)
    }
  }
}
