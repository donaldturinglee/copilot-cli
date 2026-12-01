/**
 * Implicit Fork subagent engine (`src/tools/agent_tool/fork_subagent.ts`):
 * - Byte-identical prompt-cache sharing inheriting parent `systemPrompt`,
 *   `tools`, `userContext`, `systemContext`, and `forkContextMessages` prefix
 * - Appends `<fork-boilerplate>` + `FORK_DIRECTIVE_PREFIX` and executes via
 *   `runForkedAgent` with `skipCacheWrite: true`
 * - Blocks recursive forking inside forked workers via both `querySource` and
 *   `<fork-boilerplate>` message history inspection
 */

import type { BetaToolUseBlock } from '@anthropic-ai/sdk/resources/beta/messages/messages.mjs'
import {
  FORK_BOILERPLATE_TAG,
  FORK_DIRECTIVE_PREFIX,
} from '../../constants/xml.js'
import type { QueryDeps } from '../../query/deps.js'
import type { ToolUseContext } from '../../tool.js'
import type { CanUseToolFn } from '../../types/forward.js'
import type { AssistantMessage, Message } from '../../types/message.js'
import { randomUUID } from '../../utilities/crypto.js'
import { logForDebugging } from '../../utilities/debug.js'
import { isEnvDefinedFalsy, isEnvTruthy } from '../../utilities/env_utils.js'
import { isFeatureEnabled } from '../../utilities/feature_flags.js'
import {
  type CacheSafeParams,
  createCacheSafeParams,
  type ForkedAgentResult,
  getLastCacheSafeParams,
  runForkedAgent,
  type SubagentContextOverrides,
} from '../../utilities/forked_agent.js'
import { createUserMessage } from '../../utilities/messages.js'
import type { SystemPrompt } from '../../utilities/system_prompt_type.js'
import type { BuiltInAgentDefinition } from './load_agents_dir.js'

export const FORK_SUBAGENT_TYPE = 'fork'

export const FORK_QUERY_SOURCE = `agent:builtin:${FORK_SUBAGENT_TYPE}` as const

export const FORK_PLACEHOLDER_RESULT = 'Fork started — processing in background'

export const RECURSIVE_FORK_ERROR_MESSAGE =
  'Fork is not available inside a forked worker. Complete your task directly using your tools.'

function isCoordinatorModeActive(): boolean {
  return (
    isEnvTruthy(process.env.COPILOT_CLI_COORDINATOR_MODE) ||
    isEnvTruthy(process.env.CLAUDE_CODE_COORDINATOR_MODE)
  )
}

/**
 * Returns whether implicit fork subagent mode is active.
 */
export function isForkSubagentEnabled(): boolean {
  if (isCoordinatorModeActive()) {
    return false
  }
  const explicitEnv =
    process.env.COPILOT_CLI_FORK_SUBAGENT ??
    process.env.CLAUDE_CODE_FORK_SUBAGENT
  if (isEnvDefinedFalsy(explicitEnv)) {
    return false
  }
  if (isEnvTruthy(explicitEnv)) {
    return true
  }
  return isFeatureEnabled('FORK_SUBAGENT')
}

export const FORK_AGENT: BuiltInAgentDefinition = {
  agentType: FORK_SUBAGENT_TYPE,
  whenToUse:
    'Implicit fork — inherits full conversation context and shares prompt cache. Triggered when subagent_type is omitted in fork mode.',
  tools: ['*'],
  maxTurns: 200,
  model: 'inherit',
  source: 'built-in',
  baseDir: 'built-in',
  getSystemPrompt: () => '',
}

/**
 * Detects whether `messages` already belong to a forked worker by scanning for
 * `<fork-boilerplate>` in user messages.
 */
export function isInForkChild(messages: readonly Message[]): boolean {
  return messages.some(m => {
    if (m.type !== 'user') return false
    const content = m.message.content
    if (typeof content === 'string') {
      return content.includes(`<${FORK_BOILERPLATE_TAG}>`)
    }
    if (!Array.isArray(content)) return false
    return content.some(
      block =>
        block.type === 'text' &&
        block.text.includes(`<${FORK_BOILERPLATE_TAG}>`),
    )
  })
}

/**
 * Returns true if the current execution context is already a forked worker
 * (checked via both compaction-resistant `querySource` and message history).
 */
export function isRecursiveForkAttempt(
  messages: readonly Message[],
  querySource?: string,
): boolean {
  if (querySource === FORK_QUERY_SOURCE) {
    return true
  }
  return isInForkChild(messages)
}

/**
 * Throws a deterministic error if a forked child attempts to spawn another fork.
 */
export function assertNotRecursiveFork(
  messages: readonly Message[],
  querySource?: string,
): void {
  if (isRecursiveForkAttempt(messages, querySource)) {
    throw new Error(RECURSIVE_FORK_ERROR_MESSAGE)
  }
}

export function buildChildMessage(directive: string): string {
  return `<${FORK_BOILERPLATE_TAG}>
STOP. READ THIS FIRST.

You are a forked worker process. You are NOT the main agent.

RULES (non-negotiable):
1. Your system prompt says "default to forking." IGNORE IT \u2014 that's for the parent. You ARE the fork. Do NOT spawn sub-agents; execute directly.
2. Do NOT converse, ask questions, or suggest next steps
3. Do NOT editorialize or add meta-commentary
4. USE your tools directly: Bash, Read, Write, etc.
5. If you modify files, commit your changes before reporting. Include the commit hash in your report.
6. Do NOT emit text between tool calls. Use tools silently, then report once at the end.
7. Stay strictly within your directive's scope. If you discover related systems outside your scope, mention them in one sentence at most \u2014 other workers cover those areas.
8. Keep your report under 500 words unless the directive specifies otherwise. Be factual and concise.
9. Your response MUST begin with "Scope:". No preamble, no thinking-out-loud.
10. REPORT structured facts, then stop

Output format (plain text labels, not markdown headers):
  Scope: <echo back your assigned scope in one sentence>
  Result: <the answer or key findings, limited to the scope above>
  Key files: <relevant file paths \u2014 include for research tasks>
  Files changed: <list with commit hash \u2014 include only if you modified files>
  Issues: <list \u2014 include only if there are issues to flag>
</${FORK_BOILERPLATE_TAG}>

${FORK_DIRECTIVE_PREFIX}${directive}`
}

export function buildWorktreeNotice(
  parentCwd: string,
  worktreeCwd: string,
): string {
  return `You've inherited the conversation context above from a parent agent working in ${parentCwd}. You are operating in an isolated git worktree at ${worktreeCwd} \u2014 same repository, same relative file structure, separate working copy. Paths in the inherited context refer to the parent's working directory; translate them to your worktree root. Re-read files before editing if the parent may have modified them since they appear in the context. Your changes stay in this worktree and will not affect the parent's files.`
}

function findTrailingUnresolvedToolUseBlocks(
  messages: readonly Message[],
): BetaToolUseBlock[] {
  const last = messages[messages.length - 1]
  if (!last || last.type !== 'assistant') {
    return []
  }
  return last.message.content.filter(
    (block): block is BetaToolUseBlock => block.type === 'tool_use',
  )
}

function prefixAlreadyEndsWithAssistant(
  existingPrefixMessages: readonly Message[] | undefined,
  assistantMessage: AssistantMessage,
): boolean {
  if (!existingPrefixMessages || existingPrefixMessages.length === 0) {
    return false
  }
  const tail = existingPrefixMessages[existingPrefixMessages.length - 1]
  if (!tail || tail.type !== 'assistant') {
    return false
  }
  if (tail.uuid === assistantMessage.uuid) {
    return true
  }
  const incomingIds = assistantMessage.message.content
    .filter((b): b is BetaToolUseBlock => b.type === 'tool_use')
    .map(b => b.id)
  if (incomingIds.length === 0) {
    return false
  }
  const tailIds = new Set(
    tail.message.content
      .filter((b): b is BetaToolUseBlock => b.type === 'tool_use')
      .map(b => b.id),
  )
  return incomingIds.every(id => tailIds.has(id))
}

/**
 * Builds the cache-sharing forked conversation suffix (`[assistant?, user]`).
 *
 * When `existingPrefixMessages` already ends with `assistantMessage` (for
 * example when `query()` snapshotted `CacheSafeParams` after streaming the
 * assistant message), omits the duplicate assistant clone so `tool_use` IDs
 * remain strictly unique.
 */
export function buildForkedMessages(
  directive: string,
  assistantMessage?: AssistantMessage,
  existingPrefixMessages?: readonly Message[],
): Message[] {
  if (!assistantMessage) {
    const trailingBlocks = existingPrefixMessages
      ? findTrailingUnresolvedToolUseBlocks(existingPrefixMessages)
      : []
    if (trailingBlocks.length > 0) {
      const toolResultBlocks = trailingBlocks.map(block => ({
        type: 'tool_result' as const,
        tool_use_id: block.id,
        content: [{ type: 'text' as const, text: FORK_PLACEHOLDER_RESULT }],
      }))
      return [
        createUserMessage({
          content: [
            ...toolResultBlocks,
            { type: 'text' as const, text: buildChildMessage(directive) },
          ],
        }),
      ]
    }
    return [
      createUserMessage({
        content: [{ type: 'text' as const, text: buildChildMessage(directive) }],
      }),
    ]
  }

  const toolUseBlocks = assistantMessage.message.content.filter(
    (block): block is BetaToolUseBlock => block.type === 'tool_use',
  )

  if (toolUseBlocks.length === 0) {
    logForDebugging(
      `No tool_use blocks found in assistant message for fork directive: ${directive.slice(0, 50)}`,
    )
    return [
      createUserMessage({
        content: [{ type: 'text' as const, text: buildChildMessage(directive) }],
      }),
    ]
  }

  const toolResultBlocks = toolUseBlocks.map(block => ({
    type: 'tool_result' as const,
    tool_use_id: block.id,
    content: [
      {
        type: 'text' as const,
        text: FORK_PLACEHOLDER_RESULT,
      },
    ],
  }))

  const toolResultMessage = createUserMessage({
    content: [
      ...toolResultBlocks,
      {
        type: 'text' as const,
        text: buildChildMessage(directive),
      },
    ],
  })

  if (prefixAlreadyEndsWithAssistant(existingPrefixMessages, assistantMessage)) {
    return [toolResultMessage]
  }

  const fullAssistantMessage: AssistantMessage = {
    ...assistantMessage,
    uuid: randomUUID(),
    message: {
      ...assistantMessage.message,
      content: [...assistantMessage.message.content],
    },
  }

  return [fullAssistantMessage, toolResultMessage]
}

export interface RunImplicitForkSubagentParams {
  directive: string
  assistantMessage?: AssistantMessage
  toolUseContext: ToolUseContext
  canUseTool: CanUseToolFn
  cacheSafeParams?: CacheSafeParams | null
  fallbackSystemPrompt?: SystemPrompt
  worktreeNotice?: { parentCwd: string; worktreeCwd: string }
  maxTurns?: number
  maxOutputTokens?: number
  overrides?: SubagentContextOverrides
  onMessage?: (message: Message) => void
  deps?: QueryDeps
}

/**
 * Executes an implicit Fork subagent via `runForkedAgent` (`skipCacheWrite: true`),
 * reusing the parent's exact `CacheSafeParams` (`systemPrompt`, `userContext`,
 * `systemContext`, `tools`, and `forkContextMessages` prefix) and blocking
 * recursive forks.
 */
export async function runImplicitForkSubagent(
  params: RunImplicitForkSubagentParams,
): Promise<ForkedAgentResult> {
  const currentQuerySource = params.toolUseContext.options?.querySource as
    | string
    | undefined
  assertNotRecursiveFork(params.toolUseContext.messages, currentQuerySource)

  const baseCacheParams =
    params.cacheSafeParams ??
    getLastCacheSafeParams() ??
    (params.fallbackSystemPrompt
      ? createCacheSafeParams({
          systemPrompt: params.fallbackSystemPrompt,
          userContext: {},
          systemContext: {},
          toolUseContext: params.toolUseContext,
          messages: params.toolUseContext.messages,
        })
      : null)

  if (!baseCacheParams) {
    throw new Error(
      'Cannot run implicit fork subagent: no parent CacheSafeParams snapshot available.',
    )
  }

  // Also check the snapshotted forkContextMessages for recursive fork markers
  assertNotRecursiveFork(baseCacheParams.forkContextMessages, currentQuerySource)

  // Thread exact parent tools + `querySource: 'agent:builtin:fork'` on options so
  // recursive fork attempts inside the child are deterministically blocked even
  // after context compaction.
  const parentOpts = baseCacheParams.toolUseContext.options as
    | ToolUseContext['options']
    | undefined
  const childParentContext: ToolUseContext = {
    ...baseCacheParams.toolUseContext,
    options: {
      ...(parentOpts ?? {}),
      tools: parentOpts?.tools ?? params.toolUseContext.options?.tools,
      querySource: FORK_QUERY_SOURCE,
    },
    agentType: FORK_SUBAGENT_TYPE,
  }

  const effectiveCacheSafeParams: CacheSafeParams = {
    systemPrompt: baseCacheParams.systemPrompt,
    userContext: baseCacheParams.userContext,
    systemContext: baseCacheParams.systemContext,
    toolUseContext: childParentContext,
    forkContextMessages: baseCacheParams.forkContextMessages,
  }

  const promptMessages = buildForkedMessages(
    params.directive,
    params.assistantMessage,
    effectiveCacheSafeParams.forkContextMessages,
  )

  if (params.worktreeNotice) {
    promptMessages.push(
      createUserMessage({
        content: buildWorktreeNotice(
          params.worktreeNotice.parentCwd,
          params.worktreeNotice.worktreeCwd,
        ),
      }),
    )
  }

  return runForkedAgent({
    promptMessages,
    cacheSafeParams: effectiveCacheSafeParams,
    canUseTool: params.canUseTool,
    querySource: FORK_QUERY_SOURCE,
    forkLabel: 'subagent_fork',
    overrides: params.overrides,
    maxOutputTokens: params.maxOutputTokens,
    maxTurns: params.maxTurns ?? FORK_AGENT.maxTurns,
    onMessage: params.onMessage,
    skipCacheWrite: true,
    deps: params.deps,
  })
}
