/**
 * Ink TUI renderers for `AgentTool` (`AgentPromptDisplay`, `AgentResponseDisplay`,
 * `renderToolUseMessage`, `renderToolUseTag`, `renderToolUseProgressMessage`,
 * `renderToolResultMessage`, `renderToolUseRejectedMessage`,
 * `renderToolUseErrorMessage`, `renderGroupedAgentToolUse`, `extractLastToolInfo`).
 */

import type {
  ToolResultBlockParam,
  ToolUseBlockParam,
} from '../../types/llm_ir.js'
import React from 'react'
import { AgentProgressLine } from '../../components/agent_progress_line.js'
import {
  CtrlOToExpand,
  SubAgentContext,
} from '../../components/ctrl_o_to_expand.js'
import { Byline } from '../../components/design_system/byline.js'
import { KeyboardShortcutHint } from '../../components/design_system/keyboard_shortcut_hint.js'
import { ThemedText } from '../../components/design_system/themed_text.js'
import { FallbackToolUseErrorMessage } from '../../components/fallback_tool_use_error_message.js'
import { FallbackToolUseRejectedMessage } from '../../components/fallback_tool_use_rejected_message.js'
import { Markdown } from '../../components/markdown.js'
import { MessageView } from '../../components/message.js'
import { MessageResponse } from '../../components/message_response.js'
import { ToolUseLoader } from '../../components/tool_use_loader.js'
import { Box } from '../../ink/components/box.js'
import { Text } from '../../ink/components/text.js'
import { findToolByName, type Tools } from '../../tool.js'
import type { Message, ProgressMessage } from '../../types/message.js'
import type { AgentToolProgress, ShellProgress } from '../../types/tools.js'
import { count } from '../../utilities/array.js'
import { formatDuration, formatNumber } from '../../utilities/format.js'
import {
  buildToolResultLookup,
  type ToolResultLookup,
} from '../../utilities/group_tool_uses.js'
import { createAssistantMessage } from '../../utilities/messages.js'
import type { ModelAlias } from '../../utilities/model/aliases.js'
import {
  getMainLoopModel,
  parseUserSpecifiedModel,
  renderModelName,
} from '../../utilities/model/model.js'
import type { Theme, ThemeName } from '../../utilities/theme.js'
import { getAgentColor } from './agent_color_manager.js'
import type { AgentToolResult } from './agent_tool_utils.js'
import { GENERAL_PURPOSE_AGENT } from './built_in/general_purpose_agent.js'

export type AgentUiProgress = AgentToolProgress | ShellProgress

export type AgentUiOutput =
  | (AgentToolResult & {
      status: 'completed'
      prompt: string
      worktreePath?: string
      worktreeBranch?: string
    })
  | {
      status: 'async_launched'
      isAsync?: boolean
      agentId: string
      description: string
      prompt: string
      outputFile: string
      canReadOutputFile?: boolean
    }
  | {
      status: 'remote_launched'
      taskId: string
      sessionUrl: string
      description: string
      prompt: string
      outputFile: string
    }

const MAX_PROGRESS_MESSAGES_TO_SHOW = 3
const ESTIMATED_LINES_PER_TOOL = 9
const TERMINAL_BUFFER_LINES = 7
const INITIALIZING_TEXT = 'Initializing\u2026'

const EMPTY_TOOL_RESULT_LOOKUP: ToolResultLookup = {
  resolvedIds: new Set<string>(),
  erroredIds: new Set<string>(),
  resultsById: new Map<string, ToolResultBlockParam>(),
}

function hasProgressMessage(
  data: AgentUiProgress,
): data is AgentToolProgress {
  if (!data || typeof data !== 'object' || !('message' in data)) {
    return false
  }
  const msg = (data as AgentToolProgress).message
  return msg != null && typeof msg === 'object' && 'type' in msg
}

function isSearchOrReadToolBlock(
  block: { type?: string; name?: string; input?: unknown } | undefined,
  tools: Tools,
): { isSearch: boolean; isRead: boolean } | null {
  if (!block || block.type !== 'tool_use' || !block.name) {
    return null
  }
  const tool = findToolByName(tools, block.name)
  if (tool?.isSearchOrReadCommand) {
    const parsed = tool.inputSchema.safeParse(block.input)
    if (parsed.success) {
      const info = tool.isSearchOrReadCommand(
        parsed.data as Record<string, unknown>,
      )
      if (info.isSearch || info.isRead) {
        return { isSearch: info.isSearch, isRead: info.isRead }
      }
    }
  }
  if (block.name === 'Read' || block.name === 'FileRead') {
    return { isSearch: false, isRead: true }
  }
  if (block.name === 'Glob' || block.name === 'Grep' || block.name === 'ToolSearch') {
    return { isSearch: true, isRead: false }
  }
  return null
}

function formatSearchReadSummary(
  searchCount: number,
  readCount: number,
  isActive: boolean,
): string {
  const parts: string[] = []
  if (searchCount > 0) {
    parts.push(
      `${isActive ? 'Searching' : 'Searched'} ${searchCount} ${searchCount === 1 ? 'pattern' : 'patterns'}`,
    )
  }
  if (readCount > 0) {
    parts.push(
      `${isActive ? 'Reading' : 'Read'} ${readCount} ${readCount === 1 ? 'file' : 'files'}`,
    )
  }
  return `${parts.join(', ')}${isActive ? '\u2026' : ''}`
}

export function AgentPromptDisplay({
  prompt,
  dim: _dim = false,
}: {
  prompt: string
  theme?: ThemeName
  dim?: boolean
}): React.ReactNode {
  return (
    <Box flexDirection="column">
      <ThemedText color="success" bold>
        Prompt:
      </ThemedText>
      <Box paddingLeft={2}>
        <Markdown>{prompt}</Markdown>
      </Box>
    </Box>
  )
}

export function AgentResponseDisplay({
  content,
}: {
  content: readonly { type: string; text: string }[]
  theme?: ThemeName
}): React.ReactNode {
  return (
    <Box flexDirection="column">
      <ThemedText color="success" bold>
        Response:
      </ThemedText>
      {content.map((block, index) => (
        <Box key={index} paddingLeft={2} marginTop={index === 0 ? 0 : 1}>
          <Markdown>{block.text}</Markdown>
        </Box>
      ))}
    </Box>
  )
}

function VerboseAgentTranscript({
  progressMessages,
  verbose,
}: {
  progressMessages: readonly ProgressMessage<AgentUiProgress>[]
  tools: Tools
  verbose: boolean
}): React.ReactNode {
  const innerMessages: Message[] = []
  for (const pm of progressMessages) {
    if (!hasProgressMessage(pm.data)) continue
    innerMessages.push(pm.data.message as unknown as Message)
  }
  const lookup = buildToolResultLookup(innerMessages)

  const filtered = progressMessages.filter(
    (pm): pm is ProgressMessage<AgentToolProgress> => {
      if (!hasProgressMessage(pm.data)) return false
      const msg = pm.data.message as { type?: string; toolUseResult?: unknown }
      if (msg.type === 'user' && msg.toolUseResult === undefined) {
        return false
      }
      return true
    },
  )

  return (
    <>
      {filtered.map(pm => (
        <MessageResponse key={pm.uuid} height={1}>
          <MessageView
            message={pm.data.message as unknown as Message}
            toolResults={lookup}
            verbose={verbose}
          />
        </MessageResponse>
      ))}
    </>
  )
}

export function renderToolResultMessage(
  data: AgentUiOutput,
  progressMessagesForMessage: ProgressMessage<AgentUiProgress>[],
  options: Record<string, unknown>,
): React.ReactNode {
  const tools = (options.tools as Tools | undefined) ?? []
  const verbose = Boolean(options.verbose)
  const theme = (options.theme as ThemeName | undefined) ?? 'dark'
  const isTranscriptMode = Boolean(options.isTranscriptMode)

  if (data.status === 'remote_launched') {
    return (
      <Box flexDirection="column">
        <MessageResponse height={1}>
          <Text>
            Remote agent launched{' '}
            <Text dimColor>
              {'\u00B7'} {data.taskId} {'\u00B7'} {data.sessionUrl}
            </Text>
          </Text>
        </MessageResponse>
      </Box>
    )
  }

  if (data.status === 'async_launched') {
    const { prompt } = data
    return (
      <Box flexDirection="column">
        <MessageResponse height={1}>
          <Box flexDirection="row">
            <Text>Backgrounded agent</Text>
            {!isTranscriptMode ? (
              <Box flexDirection="row">
                <Text dimColor>{' ('}</Text>
                <Byline>
                  <KeyboardShortcutHint shortcut="↓" action="manage" />
                  {prompt ? (
                    <KeyboardShortcutHint shortcut="ctrl+o" action="expand" />
                  ) : null}
                </Byline>
                <Text dimColor>{')'}</Text>
              </Box>
            ) : null}
          </Box>
        </MessageResponse>
        {isTranscriptMode && prompt ? (
          <MessageResponse>
            <AgentPromptDisplay prompt={prompt} theme={theme} />
          </MessageResponse>
        ) : null}
      </Box>
    )
  }

  if (data.status !== 'completed') {
    return null
  }

  const {
    totalDurationMs,
    totalToolUseCount,
    totalTokens,
    content,
    prompt,
    worktreePath,
    worktreeBranch,
  } = data

  const summaryParts = [
    totalToolUseCount === 1 ? '1 tool use' : `${totalToolUseCount} tool uses`,
    `${formatNumber(totalTokens)} tokens`,
    formatDuration(totalDurationMs),
  ]
  if (worktreeBranch) {
    summaryParts.push(`branch ${worktreeBranch}`)
  }

  const completionMessage = `Done (${summaryParts.join(' \u00B7 ')})`

  return (
    <Box flexDirection="column">
      {isTranscriptMode && prompt ? (
        <MessageResponse>
          <AgentPromptDisplay prompt={prompt} theme={theme} />
        </MessageResponse>
      ) : null}
      {isTranscriptMode ? (
        <VerboseAgentTranscript
          progressMessages={progressMessagesForMessage}
          tools={tools}
          verbose={verbose}
        />
      ) : null}
      {isTranscriptMode && content && content.length > 0 ? (
        <MessageResponse>
          <AgentResponseDisplay content={content} theme={theme} />
        </MessageResponse>
      ) : null}
      {worktreePath ? (
        <MessageResponse height={1}>
          <Text dimColor>
            Worktree preserved at {worktreePath}
            {worktreeBranch ? ` (${worktreeBranch})` : ''}
          </Text>
        </MessageResponse>
      ) : null}
      <MessageResponse height={1}>
        <Text dimColor>
          {completionMessage}
          {!isTranscriptMode ? (
            <>
              {' '}
              <CtrlOToExpand />
            </>
          ) : null}
        </Text>
      </MessageResponse>
    </Box>
  )
}

export function renderToolUseMessage(
  input: Partial<{ description: string; prompt: string }>,
): React.ReactNode {
  if (!input.description || !input.prompt) {
    return null
  }
  return input.description
}

export function renderToolUseTag(
  input: Partial<{
    description: string
    prompt: string
    subagent_type: string
    model?: ModelAlias | string
  }>,
): React.ReactNode {
  const tags: React.ReactNode[] = []
  if (input.model) {
    const mainModel = getMainLoopModel()
    const agentModel = parseUserSpecifiedModel(input.model)
    if (agentModel !== mainModel) {
      tags.push(
        <Box key="model" flexWrap="nowrap" marginLeft={1}>
          <Text dimColor>{renderModelName(agentModel)}</Text>
        </Box>,
      )
    }
  }
  if (tags.length === 0) {
    return null
  }
  return <>{tags}</>
}

export function renderToolUseProgressMessage(
  progressMessages: ProgressMessage<AgentUiProgress>[],
  options: Record<string, unknown>,
): React.ReactNode {
  const verbose = Boolean(options.verbose)
  const isTranscriptMode = Boolean(options.isTranscriptMode)
  const terminalSize = options.terminalSize as
    | { columns: number; rows: number }
    | undefined
  const inProgressToolCallCount = options.inProgressToolCallCount as
    | number
    | undefined

  if (!progressMessages.length) {
    return (
      <MessageResponse height={1}>
        <Text dimColor>{INITIALIZING_TEXT}</Text>
      </MessageResponse>
    )
  }

  const lineEstimate =
    (inProgressToolCallCount ?? 1) * ESTIMATED_LINES_PER_TOOL +
    TERMINAL_BUFFER_LINES
  const shouldUseCondensedMode = Boolean(
    !isTranscriptMode &&
      terminalSize &&
      terminalSize.rows &&
      terminalSize.rows < lineEstimate,
  )

  const toolUseCount = count(progressMessages, msg => {
    if (!hasProgressMessage(msg.data)) return false
    const inner = msg.data.message
    return inner.message.content.some(c => c.type === 'tool_use')
  })

  const latestAssistant = progressMessages.findLast(
    (msg): msg is ProgressMessage<AgentToolProgress> =>
      hasProgressMessage(msg.data) && msg.data.message.type === 'assistant',
  )
  let tokens: number | null = null
  if (latestAssistant?.data.message.type === 'assistant') {
    const usage = latestAssistant.data.message.message.usage
    tokens =
      (usage.cache_creation_input_tokens ?? 0) +
      (usage.cache_read_input_tokens ?? 0) +
      usage.input_tokens +
      usage.output_tokens
  }

  if (shouldUseCondensedMode) {
    return (
      <MessageResponse height={1}>
        <Text dimColor>
          In progress{'\u2026'} {'\u00B7'} <Text bold>{toolUseCount}</Text> tool{' '}
          {toolUseCount === 1 ? 'use' : 'uses'}
          {tokens ? ` \u00B7 ${formatNumber(tokens)} tokens` : ''} {'\u00B7'}{' '}
          <KeyboardShortcutHint shortcut="ctrl+o" action="expand" parens />
        </Text>
      </MessageResponse>
    )
  }

  const nonUserMessages = progressMessages.filter(
    (m): m is ProgressMessage<AgentToolProgress> =>
      hasProgressMessage(m.data) && m.data.message.type !== 'user',
  )
  const displayedMessages = isTranscriptMode
    ? nonUserMessages
    : nonUserMessages.slice(-MAX_PROGRESS_MESSAGES_TO_SHOW)
  const hiddenCount = isTranscriptMode
    ? 0
    : Math.max(0, nonUserMessages.length - MAX_PROGRESS_MESSAGES_TO_SHOW)

  const firstData = progressMessages[0]?.data
  const prompt =
    firstData && hasProgressMessage(firstData) ? firstData.prompt : undefined

  if (displayedMessages.length === 0 && !(isTranscriptMode && prompt)) {
    return (
      <MessageResponse height={1}>
        <Text dimColor>{INITIALIZING_TEXT}</Text>
      </MessageResponse>
    )
  }

  const lookup = buildToolResultLookup(
    progressMessages
      .filter((pm): pm is ProgressMessage<AgentToolProgress> =>
        hasProgressMessage(pm.data),
      )
      .map(pm => pm.data.message as unknown as Message),
  )

  return (
    <MessageResponse>
      <Box flexDirection="column">
        {isTranscriptMode && prompt ? (
          <Box marginBottom={1}>
            <AgentPromptDisplay prompt={prompt} />
          </Box>
        ) : null}
        <SubAgentContext.Provider value={true}>
          {displayedMessages.map(pm => (
            <MessageView
              key={pm.uuid}
              message={pm.data.message as unknown as Message}
              toolResults={lookup}
              verbose={verbose}
            />
          ))}
        </SubAgentContext.Provider>
        {hiddenCount > 0 ? <CtrlOToExpand hiddenCount={hiddenCount} /> : null}
      </Box>
    </MessageResponse>
  )
}

export function renderToolUseRejectedMessage(
  _input: unknown,
  options: Record<string, unknown>,
): React.ReactNode {
  const progressMessages =
    (options.progressMessagesForMessage as
      | ProgressMessage<AgentUiProgress>[]
      | undefined) ?? []
  return (
    <>
      {renderToolUseProgressMessage(progressMessages, options)}
      <FallbackToolUseRejectedMessage toolName="Agent" />
    </>
  )
}

export function renderToolUseErrorMessage(
  result: unknown,
  options: Record<string, unknown>,
): React.ReactNode {
  const progressMessages =
    (options.progressMessagesForMessage as
      | ProgressMessage<AgentUiProgress>[]
      | undefined) ?? []
  let errorText = 'Agent execution failed'
  if (typeof result === 'string') {
    errorText = result
  } else if (Array.isArray(result)) {
    const joined = result
      .map(block =>
        block && typeof block === 'object' && 'text' in block
          ? String((block as { text: unknown }).text)
          : '',
      )
      .filter(Boolean)
      .join('\n')
    if (joined) errorText = joined
  }
  return (
    <>
      {renderToolUseProgressMessage(progressMessages, options)}
      <FallbackToolUseErrorMessage message={errorText} />
    </>
  )
}

function calculateAgentStats(
  progressMessages: readonly ProgressMessage<AgentUiProgress>[],
): { toolUseCount: number; tokens: number | null } {
  const toolUseCount = count(progressMessages, msg => {
    if (!hasProgressMessage(msg.data)) return false
    const message = msg.data.message
    return (
      message.type === 'user' &&
      message.message.content.some(content => content.type === 'tool_result')
    )
  })
  const latestAssistant = progressMessages.findLast(
    (msg): msg is ProgressMessage<AgentToolProgress> =>
      hasProgressMessage(msg.data) && msg.data.message.type === 'assistant',
  )
  let tokens: number | null = null
  if (latestAssistant?.data.message.type === 'assistant') {
    const usage = latestAssistant.data.message.message.usage
    tokens =
      (usage.cache_creation_input_tokens ?? 0) +
      (usage.cache_read_input_tokens ?? 0) +
      usage.input_tokens +
      usage.output_tokens
  }
  return { toolUseCount, tokens }
}

function isCustomSubagentType(
  subagentType: string | undefined,
): subagentType is string {
  return (
    Boolean(subagentType) &&
    subagentType !== GENERAL_PURPOSE_AGENT.agentType &&
    subagentType !== 'worker'
  )
}

export interface GroupedAgentToolUseEntry {
  param: ToolUseBlockParam
  isResolved: boolean
  isError: boolean
  isInProgress: boolean
  progressMessages: ProgressMessage<AgentUiProgress>[]
  result?: {
    param: ToolResultBlockParam
    output: AgentUiOutput | { status?: string }
  }
}

export function renderGroupedAgentToolUse(
  toolUses: readonly GroupedAgentToolUseEntry[],
  options: {
    shouldAnimate: boolean
    tools: Tools
  },
): React.ReactNode | null {
  const { shouldAnimate, tools } = options

  const agentStats = toolUses.map(
    ({ param, isResolved, isError, progressMessages, result }) => {
      const stats = calculateAgentStats(progressMessages)
      const lastToolInfo = extractLastToolInfo(progressMessages, tools)
      const rawInput = (param.input ?? {}) as Partial<{
        description: string
        prompt: string
        subagent_type: string
        name: string
        team_name: string
        run_in_background: boolean
      }>

      const outputStatus = (result?.output as { status?: string } | undefined)
        ?.status
      const isTeammateSpawn = outputStatus === 'teammate_spawned'

      let agentType: string
      let description: string | undefined
      let color: keyof Theme | undefined
      let descriptionColor: keyof Theme | undefined
      let taskDescription: string | undefined

      if (isTeammateSpawn && rawInput.name) {
        agentType = `@${rawInput.name}`
        const subType = rawInput.subagent_type
        description = isCustomSubagentType(subType) ? subType : undefined
        taskDescription = rawInput.description
        descriptionColor = isCustomSubagentType(subType)
          ? (getAgentColor(subType) as keyof Theme | undefined)
          : undefined
      } else {
        agentType = userFacingName(rawInput)
        description = rawInput.description
        color = userFacingNameBackgroundColor(rawInput) as
          | keyof Theme
          | undefined
        taskDescription = undefined
      }

      const launchedAsAsync = rawInput.run_in_background === true
      const backgroundedMidExecution =
        outputStatus === 'async_launched' || outputStatus === 'remote_launched'
      const isAsync =
        launchedAsAsync || backgroundedMidExecution || isTeammateSpawn

      return {
        id: param.id,
        agentType,
        description,
        toolUseCount: stats.toolUseCount,
        tokens: stats.tokens,
        isResolved,
        isError,
        isAsync,
        color,
        descriptionColor,
        lastToolInfo,
        taskDescription,
        name: rawInput.name,
      }
    },
  )

  const anyUnresolved = toolUses.some(t => !t.isResolved)
  const anyError = toolUses.some(t => t.isError)
  const allComplete = !anyUnresolved

  const allSameType =
    agentStats.length > 0 &&
    agentStats.every(stat => stat.agentType === agentStats[0]?.agentType)
  const commonType =
    allSameType && agentStats[0]?.agentType !== 'Agent'
      ? agentStats[0]?.agentType
      : null
  const allAsync = agentStats.every(stat => stat.isAsync)

  return (
    <Box flexDirection="column">
      <Box flexDirection="row">
        <ToolUseLoader
          shouldAnimate={shouldAnimate && anyUnresolved}
          isUnresolved={anyUnresolved}
          isError={anyError}
        />
        <Text>
          {allComplete ? (
            allAsync ? (
              <>
                <Text bold>{toolUses.length}</Text> background agents launched{' '}
                <KeyboardShortcutHint shortcut="↓" action="manage" parens />
              </>
            ) : (
              <>
                <Text bold>{toolUses.length}</Text>{' '}
                {commonType ? `${commonType} agents` : 'agents'} finished
              </>
            )
          ) : (
            <>
              Running <Text bold>{toolUses.length}</Text>{' '}
              {commonType ? `${commonType} agents` : 'agents'}
              {'\u2026'}
            </>
          )}{' '}
        </Text>
        {!allAsync ? <CtrlOToExpand /> : null}
      </Box>
      {agentStats.map((stat, index) => (
        <AgentProgressLine
          key={stat.id}
          agentType={stat.agentType}
          description={stat.description}
          descriptionColor={stat.descriptionColor}
          taskDescription={stat.taskDescription}
          toolUseCount={stat.toolUseCount}
          tokens={stat.tokens}
          color={stat.color}
          isLast={index === agentStats.length - 1}
          isResolved={stat.isResolved}
          isError={stat.isError}
          isAsync={stat.isAsync}
          shouldAnimate={shouldAnimate}
          lastToolInfo={stat.lastToolInfo}
          hideType={allSameType}
          name={stat.name}
        />
      ))}
    </Box>
  )
}

export function userFacingName(
  input?: Partial<{
    description: string
    prompt: string
    subagent_type: string
    name: string
    team_name: string
  }>,
): string {
  if (
    input?.subagent_type &&
    input.subagent_type !== GENERAL_PURPOSE_AGENT.agentType
  ) {
    if (input.subagent_type === 'worker') {
      return 'Agent'
    }
    return input.subagent_type
  }
  return 'Agent'
}

export function userFacingNameBackgroundColor(
  input?: Partial<{
    description: string
    prompt: string
    subagent_type: string
  }>,
): string | undefined {
  if (!input?.subagent_type) {
    return undefined
  }
  return getAgentColor(input.subagent_type)
}

export function extractLastToolInfo(
  progressMessages: readonly ProgressMessage<AgentUiProgress>[],
  tools: Tools,
): string | null {
  const toolUseByID = new Map<string, ToolUseBlockParam>()
  for (const pm of progressMessages) {
    if (!hasProgressMessage(pm.data)) continue
    if (pm.data.message.type === 'assistant') {
      for (const c of pm.data.message.message.content) {
        if (c.type === 'tool_use') {
          toolUseByID.set(c.id, c as ToolUseBlockParam)
        }
      }
    }
  }

  let searchCount = 0
  let readCount = 0
  for (let i = progressMessages.length - 1; i >= 0; i--) {
    const msg = progressMessages[i]!
    if (!hasProgressMessage(msg.data)) continue
    const inner = msg.data.message
    let info: { isSearch: boolean; isRead: boolean } | null = null
    if (inner.type === 'assistant') {
      info = isSearchOrReadToolBlock(
        inner.message.content[0] as
          | { type?: string; name?: string; input?: unknown }
          | undefined,
        tools,
      )
    } else if (inner.type === 'user') {
      const first = inner.message.content[0]
      if (first?.type === 'tool_result') {
        const tu = toolUseByID.get(first.tool_use_id)
        info = isSearchOrReadToolBlock(tu, tools)
      }
    }
    if (info && (info.isSearch || info.isRead)) {
      if (inner.type === 'user') {
        if (info.isSearch) searchCount++
        else if (info.isRead) readCount++
      }
    } else {
      break
    }
  }

  if (searchCount + readCount >= 2) {
    return formatSearchReadSummary(searchCount, readCount, true)
  }

  const lastToolResult = progressMessages.findLast(
    (msg): msg is ProgressMessage<AgentToolProgress> => {
      if (!hasProgressMessage(msg.data)) return false
      const message = msg.data.message
      return (
        message.type === 'user' &&
        message.message.content.some(c => c.type === 'tool_result')
      )
    },
  )

  if (lastToolResult?.data.message.type === 'user') {
    const toolResultBlock = lastToolResult.data.message.message.content.find(
      c => c.type === 'tool_result',
    )
    if (toolResultBlock?.type === 'tool_result') {
      const toolUseBlock = toolUseByID.get(toolResultBlock.tool_use_id)
      if (toolUseBlock) {
        const tool = findToolByName(tools, toolUseBlock.name)
        if (!tool) {
          return toolUseBlock.name
        }
        const parsedInput = tool.inputSchema.safeParse(toolUseBlock.input)
        const displayName = tool.userFacingName(
          parsedInput.success
            ? (parsedInput.data as Record<string, unknown>)
            : undefined,
        )
        if (tool.getToolUseSummary) {
          const summary = tool.getToolUseSummary(
            parsedInput.success
              ? (parsedInput.data as Record<string, unknown>)
              : undefined,
          )
          if (summary) {
            return `${displayName}: ${summary}`
          }
        }
        return displayName
      }
    }
  }

  return null
}
