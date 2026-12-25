/**
 * Subagent tool filtering (including anti-recursion guards), model inheritance,
 * sidechain transcript/metadata persistence, and async lifecycle orchestration.
 */

import { appendFile, mkdir, readFile, writeFile } from 'fs/promises'
import { dirname } from 'path'
import { z } from 'zod/v4'
import { clearInvokedSkillsForAgent } from '../../bootstrap/state.js'
import {
  ALL_AGENT_DISALLOWED_TOOLS,
  ASYNC_AGENT_ALLOWED_TOOLS,
  CUSTOM_AGENT_DISALLOWED_TOOLS,
  EXIT_PLAN_MODE_TOOL_NAME,
  IN_PROCESS_TEAMMATE_ALLOWED_TOOLS,
} from '../../constants/tools.js'
import type { QueryDeps } from '../../query/deps.js'
import {
  logEvent,
  type VerifiedNonSensitiveAnalyticsMetadata,
} from '../../services/analytics/index.js'
import { clearDumpState } from '../../services/api/dump_prompts.js'
import type { AppState } from '../../state/app_state_store.js'
import type { SetAppState } from '../../task.js'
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
  type ProgressTracker,
  updateAgentProgress as updateAsyncAgentProgress,
  updateProgressFromMessage,
} from '../../tasks/local_agent_task/local_agent_task.js'
import {
  type AnyTool,
  type ContentReplacementStateView,
  toolMatchesName,
  type Tools,
  type ToolUseContext,
} from '../../tool.js'
import type { ContentReplacementRecord, ModelOption } from '../../types/forward.js'
import { type AgentId, asAgentId } from '../../types/ids.js'
import type { Message } from '../../types/message.js'
import type {
  PermissionMode,
  PermissionRule,
  PermissionRuleSource,
  ToolPermissionContext,
} from '../../types/permissions.js'
import type { DeepImmutable } from '../../types/utils.js'
import { isInProcessTeammate } from '../../utilities/agent_context.js'
import { logForDebugging } from '../../utilities/debug.js'
import { isInProtectedNamespace } from '../../utilities/env_utils.js'
import { AbortError, errorMessage, isEnoent } from '../../utilities/errors.js'
import type { CacheSafeParams } from '../../utilities/forked_agent.js'
import { lazySchema } from '../../utilities/lazy_schema.js'
import {
  extractTextContent,
  getLastAssistantMessage,
} from '../../utilities/messages.js'
import {
  AGENT_MODEL_OPTIONS,
  getAgentModel,
} from '../../utilities/model/agent.js'
import {
  getDefaultHaikuModel,
  getDefaultOpusModel,
  getDefaultSonnetModel,
  getPublicModelName,
  resolveProviderTierModel,
} from '../../utilities/model/model.js'
import {
  getApiProvider,
  isAnthropicProvider,
} from '../../utilities/model/providers.js'
import {
  isRuleToolNameMatch,
  permissionRuleValueFromString,
} from '../../utilities/permissions/permission_rule_parser.js'
import { classifyYoloAction } from '../../utilities/permissions/yolo_classifier.js'
import {
  buildConversationChain,
  getAgentTranscriptPath,
  loadTranscriptFile,
} from '../../utilities/session_storage.js'
import { jsonParse, jsonStringify } from '../../utilities/slow_operations.js'
import { emitTaskProgress as emitTaskProgressEvent } from '../../utilities/task/sdk_progress.js'
import { isFeatureEnabled } from '../../utilities/feature_flags.js'
import {
  cloneContentReplacementState,
  type ContentReplacementState,
  createContentReplacementState,
} from '../../utilities/tool_result_storage.js'
import { AGENT_TOOL_NAME, LEGACY_AGENT_TOOL_NAME } from './constants.js'
import type { AgentDefinition } from './load_agents_dir.js'

export { AGENT_MODEL_OPTIONS, getAgentModel }

export interface ResolvedAgentTools {
  hasWildcard: boolean
  validTools: string[]
  invalidTools: string[]
  resolvedTools: AnyTool[]
  allowedAgentTypes?: string[]
}

export interface FilterToolsForAgentOptions {
  tools: Tools
  isBuiltIn: boolean
  isAsync?: boolean
  permissionMode?: PermissionMode
  allowAgentTool?: boolean
  isCoordinator?: boolean
}

/**
 * Filters a tool pool for a subagent:
 * - Blocks `ALL_AGENT_DISALLOWED_TOOLS` (except `ExitPlanMode` in `plan` mode)
 * - Blocks nested `Agent` / `Task` tool to prevent infinite subagent recursion
 *   unless `isCoordinator` or `allowAgentTool` is explicitly enabled (or
 *   running as an in-process swarm teammate)
 * - Restricts async background agents to `ASYNC_AGENT_ALLOWED_TOOLS` (plus MCP tools)
 */
export function filterToolsForAgent({
  tools,
  isBuiltIn,
  isAsync = false,
  permissionMode,
  allowAgentTool = false,
  isCoordinator = false,
}: FilterToolsForAgentOptions): AnyTool[] {
  const inProcessTeammate = isInProcessTeammate()

  return tools.filter((tool): tool is AnyTool => {
    if (tool.name.startsWith('mcp__') || tool.isMcp) {
      return true
    }

    if (
      toolMatchesName(tool, EXIT_PLAN_MODE_TOOL_NAME) &&
      permissionMode === 'plan'
    ) {
      return true
    }

    // Anti-recursion guard: subagents cannot invoke Agent/Task unless explicitly allowed or coordinator
    if (
      toolMatchesName(tool, AGENT_TOOL_NAME) ||
      tool.name === LEGACY_AGENT_TOOL_NAME
    ) {
      if (isCoordinator || allowAgentTool) {
        return true
      }
      if (inProcessTeammate) {
        return true
      }
      return false
    }

    if (ALL_AGENT_DISALLOWED_TOOLS.has(tool.name)) {
      return false
    }

    if (!isBuiltIn && CUSTOM_AGENT_DISALLOWED_TOOLS.has(tool.name)) {
      return false
    }

    if (isAsync && !ASYNC_AGENT_ALLOWED_TOOLS.has(tool.name)) {
      if (
        inProcessTeammate &&
        IN_PROCESS_TEAMMATE_ALLOWED_TOOLS.has(tool.name)
      ) {
        return true
      }
      return false
    }

    return true
  })
}

export interface ResolveAgentToolsOptions {
  isCoordinator?: boolean
  allowAgentTool?: boolean
}

/**
 * Resolves and validates an `AgentDefinition`'s allowed and disallowed tools
 * against `availableTools`, enforcing anti-recursion and wildcard semantics.
 */
export function resolveAgentTools(
  agentDefinition: Pick<
    AgentDefinition,
    'tools' | 'disallowedTools' | 'source' | 'permissionMode'
  >,
  availableTools: Tools,
  isAsync = false,
  isMainThread = false,
  options?: ResolveAgentToolsOptions,
): ResolvedAgentTools {
  const {
    tools: agentTools,
    disallowedTools,
    source,
    permissionMode,
  } = agentDefinition

  const allowNestedAgent =
    isMainThread ||
    Boolean(options?.isCoordinator) ||
    Boolean(options?.allowAgentTool)

  const filteredAvailableTools: AnyTool[] = isMainThread
    ? [...availableTools]
    : filterToolsForAgent({
        tools: availableTools,
        isBuiltIn: source === 'built-in',
        isAsync,
        permissionMode,
        allowAgentTool: options?.allowAgentTool,
        isCoordinator: options?.isCoordinator,
      })

  const disallowedToolSet = new Set(
    disallowedTools?.map(toolSpec => {
      const { toolName } = permissionRuleValueFromString(toolSpec)
      return toolName
    }) ?? [],
  )

  const allowedAvailableTools = filteredAvailableTools.filter(tool => {
    if (disallowedToolSet.has(tool.name)) {
      return false
    }
    if (
      disallowedToolSet.has(AGENT_TOOL_NAME) &&
      toolMatchesName(tool, AGENT_TOOL_NAME)
    ) {
      return false
    }
    return true
  })

  const hasWildcard =
    agentTools === undefined ||
    (agentTools.length === 1 && agentTools[0] === '*')
  if (hasWildcard) {
    return {
      hasWildcard: true,
      validTools: [],
      invalidTools: [],
      resolvedTools: allowedAvailableTools,
    }
  }

  const availableToolMap = new Map<string, AnyTool>()
  for (const tool of allowedAvailableTools) {
    availableToolMap.set(tool.name, tool)
    if (tool.aliases) {
      for (const alias of tool.aliases) {
        if (!availableToolMap.has(alias)) {
          availableToolMap.set(alias, tool)
        }
      }
    }
  }

  const validTools: string[] = []
  const invalidTools: string[] = []
  const resolved: AnyTool[] = []
  const resolvedToolsSet = new Set<AnyTool>()
  let allowedAgentTypes: string[] | undefined

  for (const toolSpec of agentTools) {
    const { toolName, ruleContent } = permissionRuleValueFromString(toolSpec)

    if (toolName === AGENT_TOOL_NAME || toolName === LEGACY_AGENT_TOOL_NAME) {
      if (ruleContent) {
        allowedAgentTypes = ruleContent
          .split(',')
          .map(s => s.trim())
          .filter(Boolean)
      }
      if (!allowNestedAgent) {
        validTools.push(toolSpec)
        continue
      }
    }

    const tool = availableToolMap.get(toolName)
    if (tool) {
      validTools.push(toolSpec)
      if (!resolvedToolsSet.has(tool)) {
        resolved.push(tool)
        resolvedToolsSet.add(tool)
      }
    } else {
      invalidTools.push(toolSpec)
    }
  }

  return {
    hasWildcard: false,
    validTools,
    invalidTools,
    resolvedTools: resolved,
    allowedAgentTypes,
  }
}

const RULE_SOURCES_ORDER: readonly PermissionRuleSource[] = [
  'policySettings',
  'flagSettings',
  'cliArg',
  'command',
  'localSettings',
  'projectSettings',
  'userSettings',
  'session',
]

export function getDenyRuleForAgent(
  permissionContext: DeepImmutable<ToolPermissionContext>,
  toolName: string,
  agentType: string,
): PermissionRule | undefined {
  for (const source of RULE_SOURCES_ORDER) {
    const entries = permissionContext.alwaysDenyRules[source]
    if (!entries) continue
    for (const raw of entries) {
      const ruleValue = permissionRuleValueFromString(raw)
      if (
        !isRuleToolNameMatch(ruleValue.toolName, {
          name: toolName,
          aliases: [LEGACY_AGENT_TOOL_NAME],
        })
      ) {
        continue
      }
      if (!ruleValue.ruleContent) {
        return { source, ruleBehavior: 'deny', ruleValue }
      }
      const deniedTypes = ruleValue.ruleContent
        .split(',')
        .map(s => s.trim().toLowerCase())
      if (deniedTypes.includes(agentType.toLowerCase())) {
        return { source, ruleBehavior: 'deny', ruleValue }
      }
    }
  }
  return undefined
}

export function filterDeniedAgents<T extends { agentType: string }>(
  agents: readonly T[],
  permissionContext: DeepImmutable<ToolPermissionContext>,
  toolName: string = AGENT_TOOL_NAME,
): T[] {
  return agents.filter(
    agent =>
      getDenyRuleForAgent(permissionContext, toolName, agent.agentType) ===
      undefined,
  )
}

export function getAgentModelDisplay(model: string | undefined): string {
  if (!model || model.toLowerCase() === 'inherit') {
    return 'Inherit from parent'
  }
  return getPublicModelName(model)
}

export function getAgentModelOptions(): ModelOption[] {
  if (!isAnthropicProvider(getApiProvider())) {
    return [
      {
        value: 'sonnet',
        label: `Balanced (${getPublicModelName(resolveProviderTierModel('balanced'))})`,
        description: 'Balanced performance and speed for most subagent tasks',
      },
      {
        value: 'opus',
        label: `Reasoning (${getPublicModelName(resolveProviderTierModel('reasoning'))})`,
        description:
          'Most capable model for complex reasoning and architecture',
      },
      {
        value: 'haiku',
        label: `Fast (${getPublicModelName(resolveProviderTierModel('fast'))})`,
        description: 'Fastest and most economical for search and exploration',
      },
      {
        value: 'inherit',
        label: 'Inherit from parent',
        description: 'Use the same model as the parent conversation',
      },
    ]
  }

  return [
    {
      value: 'sonnet',
      label: `Sonnet (${getPublicModelName(getDefaultSonnetModel())})`,
      description: 'Balanced performance and speed for most subagent tasks',
    },
    {
      value: 'opus',
      label: `Opus (${getPublicModelName(getDefaultOpusModel())})`,
      description: 'Most capable model for complex reasoning and architecture',
    },
    {
      value: 'haiku',
      label: `Haiku (${getPublicModelName(getDefaultHaikuModel())})`,
      description: 'Fastest and most economical for search and exploration',
    },
    {
      value: 'inherit',
      label: 'Inherit from parent',
      description: 'Use the same model as the parent conversation',
    },
  ]
}

export interface AgentMetadata {
  agentType: string
  worktreePath?: string
  worktreeBranch?: string
  description?: string
}

const inMemoryAgentTranscripts = new Map<
  string,
  {
    messages: Message[]
    contentReplacements: ContentReplacementRecord[]
  }
>()

const inMemoryAgentMetadata = new Map<string, AgentMetadata>()

function getAgentMetadataPath(agentId: AgentId | string): string {
  return getAgentTranscriptPath(agentId).replace(/\.jsonl$/, '.meta.json')
}

export async function writeAgentMetadata(
  agentId: AgentId | string,
  metadata: AgentMetadata,
): Promise<void> {
  const key = String(agentId)
  inMemoryAgentMetadata.set(key, { ...metadata })
  const metaPath = getAgentMetadataPath(agentId)
  await mkdir(dirname(metaPath), { recursive: true, mode: 0o700 })
  await writeFile(metaPath, jsonStringify(metadata), {
    encoding: 'utf-8',
    mode: 0o600,
  })
}

export async function readAgentMetadata(
  agentId: AgentId | string,
): Promise<AgentMetadata | null> {
  const metaPath = getAgentMetadataPath(agentId)
  try {
    const raw = await readFile(metaPath, 'utf-8')
    return jsonParse(raw) as AgentMetadata
  } catch (err) {
    if (isEnoent(err)) {
      return inMemoryAgentMetadata.get(String(agentId)) ?? null
    }
    return inMemoryAgentMetadata.get(String(agentId)) ?? null
  }
}

export async function recordSidechainTranscript(
  messages: readonly Message[],
  agentId: string,
  startingParentUuid?: string | null,
): Promise<void> {
  if (messages.length === 0) return

  const existing = inMemoryAgentTranscripts.get(agentId) ?? {
    messages: [],
    contentReplacements: [],
  }
  const seenUuids = new Set(existing.messages.map(m => m.uuid))
  for (const msg of messages) {
    if (!seenUuids.has(msg.uuid)) {
      seenUuids.add(msg.uuid)
      existing.messages.push(msg)
    }
  }
  inMemoryAgentTranscripts.set(agentId, existing)

  const transcriptPath = getAgentTranscriptPath(asAgentId(agentId))
  await mkdir(dirname(transcriptPath), { recursive: true, mode: 0o700 })

  let parentUuid: string | null = startingParentUuid ?? null
  const lines: string[] = []
  for (const msg of messages) {
    const serialized = {
      ...msg,
      parentUuid,
      isSidechain: true,
      agentId,
    }
    lines.push(jsonStringify(serialized))
    if (msg.type !== 'progress') {
      parentUuid = msg.uuid
    }
  }
  await appendFile(transcriptPath, `${lines.join('\n')}\n`, {
    encoding: 'utf-8',
    mode: 0o600,
  })
}

export async function getAgentTranscript(
  agentId: AgentId | string,
): Promise<{
  messages: Message[]
  contentReplacements: ContentReplacementRecord[]
} | null> {
  const key = String(agentId)
  const agentFile = getAgentTranscriptPath(agentId)

  try {
    const loaded = await loadTranscriptFile(agentFile)
    const sidechainMessages = Array.from(loaded.messages.values()).filter(
      msg => msg.agentId === key || msg.isSidechain,
    )
    if (sidechainMessages.length > 0) {
      const parentUuids = new Set(
        sidechainMessages
          .map(msg => msg.parentUuid)
          .filter((id): id is NonNullable<typeof id> => Boolean(id)),
      )
      const leaves = sidechainMessages.filter(msg => !parentUuids.has(msg.uuid))
      const leaf = leaves[leaves.length - 1] ?? sidechainMessages.at(-1)
      if (leaf) {
        const chain = buildConversationChain(loaded.messages, leaf)
        const stripped: Message[] = chain.map(entry => {
          const copy = { ...(entry as unknown as Record<string, unknown>) }
          delete copy.parentUuid
          delete copy.isSidechain
          return copy as unknown as Message
        })
        return {
          messages: stripped,
          contentReplacements:
            loaded.contentReplacementsByAgent.get(key) ??
            loaded.contentReplacements,
        }
      }
    }
  } catch {
    // Fall back to in-memory transcript cache below
  }

  const mem = inMemoryAgentTranscripts.get(key)
  if (mem && mem.messages.length > 0) {
    return {
      messages: [...mem.messages],
      contentReplacements: [...mem.contentReplacements],
    }
  }

  return null
}

export function reconstructForSubagentResume(
  parentState: ContentReplacementStateView | undefined,
  _resumedMessages: readonly Message[],
  records: readonly ContentReplacementRecord[],
): ContentReplacementState {
  const state = parentState
    ? cloneContentReplacementState(parentState)
    : createContentReplacementState()
  for (const record of records) {
    state.seenIds.add(record.toolUseId)
    state.replacements.set(record.toolUseId, record.replacement)
    state.records.push({ ...record })
  }
  return state
}

export function clearInMemoryAgentTranscriptsForTesting(): void {
  inMemoryAgentTranscripts.clear()
  inMemoryAgentMetadata.clear()
}

export const agentToolResultSchema = lazySchema(() =>
  z.object({
    agentId: z.string(),
    agentType: z.string().optional(),
    content: z.array(z.object({ type: z.literal('text'), text: z.string() })),
    totalToolUseCount: z.number(),
    totalDurationMs: z.number(),
    totalTokens: z.number(),
    usage: z.object({
      input_tokens: z.number(),
      output_tokens: z.number(),
      cache_creation_input_tokens: z.number().nullable(),
      cache_read_input_tokens: z.number().nullable(),
      server_tool_use: z
        .object({
          web_search_requests: z.number(),
          web_fetch_requests: z.number(),
        })
        .nullable()
        .optional(),
      service_tier: z
        .enum(['standard', 'priority', 'batch'])
        .nullable()
        .optional(),
      cache_creation: z
        .object({
          ephemeral_1h_input_tokens: z.number(),
          ephemeral_5m_input_tokens: z.number(),
        })
        .nullable()
        .optional(),
    }),
  }),
)

export type AgentToolResult = z.input<ReturnType<typeof agentToolResultSchema>>

export function countToolUses(messages: readonly Message[]): number {
  let count = 0
  for (const m of messages) {
    if (m.type === 'assistant') {
      for (const block of m.message.content) {
        if (block.type === 'tool_use') {
          count++
        }
      }
    }
  }
  return count
}

function computeTotalTokensFromUsage(usage: {
  input_tokens?: number
  output_tokens?: number
  cache_creation_input_tokens?: number | null
  cache_read_input_tokens?: number | null
}): number {
  return (
    (usage.input_tokens ?? 0) +
    (usage.output_tokens ?? 0) +
    (usage.cache_creation_input_tokens ?? 0) +
    (usage.cache_read_input_tokens ?? 0)
  )
}

export function finalizeAgentTool(
  agentMessages: readonly Message[],
  agentId: string,
  metadata: {
    prompt: string
    resolvedAgentModel: string
    isBuiltInAgent: boolean
    startTime: number
    agentType: string
    isAsync: boolean
  },
): AgentToolResult {
  const {
    prompt,
    resolvedAgentModel,
    isBuiltInAgent,
    startTime,
    agentType,
    isAsync,
  } = metadata

  const lastAssistantMessage = getLastAssistantMessage(agentMessages)
  if (lastAssistantMessage === undefined) {
    throw new Error('No assistant messages found')
  }

  let textBlocks = lastAssistantMessage.message.content
    .filter(
      (b): b is Extract<typeof b, { type: 'text' }> => b.type === 'text',
    )
    .map(b => ({ type: 'text' as const, text: b.text }))

  if (textBlocks.length === 0) {
    for (let i = agentMessages.length - 1; i >= 0; i--) {
      const m = agentMessages[i]!
      if (m.type !== 'assistant') continue
      const candidate = m.message.content
        .filter(
          (b): b is Extract<typeof b, { type: 'text' }> => b.type === 'text',
        )
        .map(b => ({ type: 'text' as const, text: b.text }))
      if (candidate.length > 0) {
        textBlocks = candidate
        break
      }
    }
  }

  const rawUsage = lastAssistantMessage.message.usage
  const totalTokens = computeTotalTokensFromUsage(rawUsage)
  const totalToolUseCount = countToolUses(agentMessages)

  logEvent('copilot_agent_tool_completed', {
    agent_type: agentType as VerifiedNonSensitiveAnalyticsMetadata,
    model: resolvedAgentModel as VerifiedNonSensitiveAnalyticsMetadata,
    prompt_char_count: prompt.length,
    response_char_count: textBlocks.length,
    assistant_message_count: agentMessages.length,
    total_tool_uses: totalToolUseCount,
    duration_ms: Date.now() - startTime,
    total_tokens: totalTokens,
    is_built_in_agent: isBuiltInAgent,
    is_async: isAsync,
  })

  if (lastAssistantMessage.requestId) {
    logEvent('copilot_cache_eviction_hint', {
      scope: 'subagent_end' as VerifiedNonSensitiveAnalyticsMetadata,
      last_request_id:
        lastAssistantMessage.requestId as VerifiedNonSensitiveAnalyticsMetadata,
    })
  }

  return {
    agentId,
    agentType,
    content: textBlocks,
    totalDurationMs: Date.now() - startTime,
    totalTokens,
    totalToolUseCount,
    usage: {
      input_tokens: rawUsage.input_tokens ?? 0,
      output_tokens: rawUsage.output_tokens ?? 0,
      cache_creation_input_tokens:
        rawUsage.cache_creation_input_tokens ?? null,
      cache_read_input_tokens: rawUsage.cache_read_input_tokens ?? null,
      server_tool_use: null,
      service_tier: null,
      cache_creation: null,
    },
  }
}

export function getLastToolUseName(message: Message): string | undefined {
  if (message.type !== 'assistant') return undefined
  for (let i = message.message.content.length - 1; i >= 0; i--) {
    const block = message.message.content[i]
    if (block?.type === 'tool_use') {
      return block.name
    }
  }
  return undefined
}

export function emitTaskProgress(
  tracker: ProgressTracker,
  taskId: string,
  toolUseId: string | undefined,
  description: string,
  startTime: number,
  lastToolName: string,
): void {
  const progress = getProgressUpdate(tracker)
  emitTaskProgressEvent({
    taskId,
    toolUseId,
    description: progress.lastActivity?.activityDescription ?? description,
    startTime,
    totalTokens: progress.tokenCount,
    toolUses: progress.toolUseCount,
    lastToolName,
  })
}

export async function classifyHandoffIfNeeded({
  agentMessages,
  tools,
  toolPermissionContext,
  abortSignal,
  subagentType,
  totalToolUseCount,
}: {
  agentMessages: readonly Message[]
  tools: Tools
  toolPermissionContext: AppState['toolPermissionContext']
  abortSignal: AbortSignal
  subagentType: string
  totalToolUseCount: number
}): Promise<string | null> {
  if (!isFeatureEnabled('TRANSCRIPT_CLASSIFIER')) {
    return null
  }
  if (toolPermissionContext.mode !== 'auto') {
    return null
  }

  const handoffTool =
    tools.find(t => toolMatchesName(t, AGENT_TOOL_NAME)) ?? tools[0]
  if (!handoffTool) {
    return null
  }

  const classifierResult = await classifyYoloAction({
    toolName: handoffTool.name,
    input: {
      handoff:
        "Sub-agent has finished and is handing back control to the main agent. Review the sub-agent's work based on the block rules and let the main agent know if any file is dangerous.",
      subagent_type: subagentType,
    },
    messages: agentMessages,
    signal: abortSignal,
  })

  logEvent('copilot_auto_mode_decision', {
    decision: (classifierResult.unavailable
      ? 'unavailable'
      : classifierResult.shouldBlock
        ? 'blocked'
        : 'allowed') as VerifiedNonSensitiveAnalyticsMetadata,
    toolName: LEGACY_AGENT_TOOL_NAME as VerifiedNonSensitiveAnalyticsMetadata,
    inProtectedNamespace: isInProtectedNamespace(),
    agentType: subagentType as VerifiedNonSensitiveAnalyticsMetadata,
    toolUseCount: totalToolUseCount,
    isHandoff: true,
  })

  if (classifierResult.shouldBlock) {
    if (classifierResult.unavailable) {
      return `Note: The safety classifier was unavailable when reviewing this sub-agent's work. Please carefully verify the sub-agent's actions and output before acting on them.`
    }
    return `SECURITY WARNING: This sub-agent performed actions that may violate security policy. Reason: ${classifierResult.reason}. Review the sub-agent's actions carefully before acting on its output.`
  }

  return null
}

export function extractPartialResult(
  messages: readonly Message[],
): string | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!
    if (m.type !== 'assistant') continue
    const text = extractTextContent(m.message.content, '\n')
    if (text) {
      return text
    }
  }
  return undefined
}

export interface RunAsyncAgentLifecycleParams {
  taskId: string
  abortController: AbortController
  makeStream: (
    onCacheSafeParams: ((p: CacheSafeParams) => void) | undefined,
  ) => AsyncGenerator<Message, void>
  metadata: Parameters<typeof finalizeAgentTool>[2]
  description: string
  toolUseContext: ToolUseContext
  rootSetAppState: SetAppState
  agentIdForCleanup: string
  enableSummarization?: boolean
  toolUseId?: string
  getWorktreeResult: () => Promise<{
    worktreePath?: string
    worktreeBranch?: string
  }>
  deps?: QueryDeps
}

/**
 * Drives a background `LocalAgentTask` from stream iteration through terminal
 * state transition, worktree cleanup/preservation, and `<task-notification>`.
 */
export async function runAsyncAgentLifecycle({
  taskId,
  abortController,
  makeStream,
  metadata,
  description,
  toolUseContext,
  rootSetAppState,
  agentIdForCleanup,
  toolUseId,
  getWorktreeResult,
}: RunAsyncAgentLifecycleParams): Promise<void> {
  const agentMessages: Message[] = []
  const availableTools = toolUseContext.options?.tools ?? []
  try {
    const tracker = createProgressTracker()
    const resolveActivity = createActivityDescriptionResolver(availableTools)

    for await (const message of makeStream(undefined)) {
      agentMessages.push(message)
      void appendFallbackAgentTaskOutput(taskId, message)

      rootSetAppState(prev => {
        const t = prev.tasks[taskId]
        if (!isLocalAgentTask(t) || !t.retain) return prev
        const base = t.messages ?? []
        return {
          ...prev,
          tasks: {
            ...prev.tasks,
            [taskId]: { ...t, messages: [...base, message] },
          },
        }
      })

      updateProgressFromMessage(tracker, message, resolveActivity, availableTools)
      updateAsyncAgentProgress(
        taskId,
        getProgressUpdate(tracker),
        rootSetAppState,
      )
      const lastToolName = getLastToolUseName(message)
      if (lastToolName) {
        emitTaskProgress(
          tracker,
          taskId,
          toolUseId,
          description,
          metadata.startTime,
          lastToolName,
        )
      }
    }

    const agentResult = finalizeAgentTool(agentMessages, taskId, metadata)
    const worktreeResult = await getWorktreeResult()

    completeAsyncAgent(agentResult, rootSetAppState, worktreeResult)

    let finalMessage = extractTextContent(agentResult.content, '\n')
    const currentState = toolUseContext.getAppState?.()
    if (currentState) {
      const handoffWarning = await classifyHandoffIfNeeded({
        agentMessages,
        tools: availableTools,
        toolPermissionContext: currentState.toolPermissionContext,
        abortSignal: abortController.signal,
        subagentType: metadata.agentType,
        totalToolUseCount: agentResult.totalToolUseCount,
      })
      if (handoffWarning) {
        finalMessage = `${handoffWarning}\n\n${finalMessage}`
      }
    }

    enqueueAgentNotification({
      taskId,
      description,
      status: 'completed',
      setAppState: rootSetAppState,
      finalMessage,
      usage: {
        totalTokens: getTokenCountFromTracker(tracker),
        toolUses: agentResult.totalToolUseCount,
        durationMs: agentResult.totalDurationMs,
      },
      toolUseId,
      ...worktreeResult,
    })
  } catch (error) {
    if (error instanceof AbortError || abortController.signal.aborted) {
      killAsyncAgent(taskId, rootSetAppState)
      logEvent('copilot_agent_tool_terminated', {
        agent_type: metadata.agentType as VerifiedNonSensitiveAnalyticsMetadata,
        model:
          metadata.resolvedAgentModel as VerifiedNonSensitiveAnalyticsMetadata,
        duration_ms: Date.now() - metadata.startTime,
        is_async: true,
        is_built_in_agent: metadata.isBuiltInAgent,
        reason: 'user_kill_async' as VerifiedNonSensitiveAnalyticsMetadata,
      })
      const worktreeResult = await getWorktreeResult()
      const partialResult = extractPartialResult(agentMessages)
      enqueueAgentNotification({
        taskId,
        description,
        status: 'killed',
        setAppState: rootSetAppState,
        toolUseId,
        finalMessage: partialResult,
        ...worktreeResult,
      })
      return
    }

    const msg = errorMessage(error)
    const worktreeResult = await getWorktreeResult()
    failAsyncAgent(taskId, msg, rootSetAppState, worktreeResult)
    logForDebugging(`Async agent ${taskId} failed: ${msg}`, { level: 'error' })
    enqueueAgentNotification({
      taskId,
      description,
      status: 'failed',
      error: msg,
      setAppState: rootSetAppState,
      toolUseId,
      ...worktreeResult,
    })
  } finally {
    clearInvokedSkillsForAgent(agentIdForCleanup)
    clearDumpState()
  }
}
