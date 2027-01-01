import React, { memo } from 'react'
import { BLACK_CIRCLE } from '../../constants/figures.js'
import { Box } from '../../ink/components/box.js'
import { NoSelect } from '../../ink/components/no_select.js'
import type { Tools } from '../../tool.js'
import type { ToolResultBlockParam } from '../../types/llm_ir.js'
import type { ProgressMessage } from '../../types/message.js'
import type { ThemeColorKey } from '../design_system/color.js'
import { ThemedText } from '../design_system/themed_text.js'
import { FallbackToolUseRejectedMessage } from '../fallback_tool_use_rejected_message.js'
import { FilePathLink } from '../file_path_link.js'
import { Markdown } from '../markdown.js'
import { MessageResponse } from '../message_response.js'
import { ToolUseLoader } from '../tool_use_loader.js'
import { ToolResultMessageView } from './tool_result_message_view.js'

const SILENT_INTERNAL_TOOLS = new Set([
  'TodoWrite',
  'ToolSearch',
  'TaskCreate',
  'TaskGet',
  'TaskList',
  'TaskUpdate',
])

export type ToolUseMessageViewProps = {
  toolName: string
  toolUseId: string
  input: unknown
  result?: ToolResultBlockParam
  toolUseResult?: unknown
  progressMessages?: ProgressMessage[]
  isResolved: boolean
  isActive?: boolean
  isError: boolean
  verbose?: boolean
  width?: number
  tools?: Tools
}

function getV1BadgeName(
  toolName: string,
  obj: Record<string, unknown> | null,
  customName?: string,
): string {
  switch (toolName) {
    case 'Edit':
    case 'FileEdit':
      return obj?.old_string === '' ? 'Create' : 'Update'
    case 'Read':
    case 'FileRead':
      return 'Read'
    case 'Write':
    case 'FileWrite':
      return 'Write'
    case 'Glob':
    case 'Grep':
      return 'Search'
    case 'WebFetch':
      return 'Fetch'
    case 'WebSearch':
      return 'Web Search'
    case 'NotebookEdit':
      return 'Edit Notebook'
    default: {
      if (customName) {
        const parenIdx = customName.indexOf('(')
        return parenIdx > 0 ? customName.slice(0, parenIdx).trim() : customName
      }
      return toolName
    }
  }
}

function summarizeToolInput(
  toolName: string,
  input: unknown,
): {
  summary: string
  filePath?: string
} {
  if (!input || typeof input !== 'object') {
    return { summary: '' }
  }
  const obj = input as Record<string, unknown>
  if (typeof obj.file_path === 'string') {
    return { summary: obj.file_path, filePath: obj.file_path }
  }
  if (typeof obj.notebook_path === 'string') {
    return { summary: obj.notebook_path, filePath: obj.notebook_path }
  }
  if (typeof obj.command === 'string') {
    const lines = obj.command.split('\n').filter(l => l.trim().length > 0)
    const preview = lines.slice(0, 2).join('; ')
    const trimmed =
      preview.length > 160 ? `${preview.slice(0, 157)}…` : preview
    return { summary: trimmed }
  }
  if (typeof obj.pattern === 'string') {
    const parts = [`pattern: "${obj.pattern}"`]
    if (typeof obj.path === 'string' && obj.path.trim()) {
      parts.push(`path: "${obj.path}"`)
    }
    return { summary: parts.join(', ') }
  }
  if (typeof obj.url === 'string') {
    return { summary: obj.url }
  }
  if (typeof obj.query === 'string') {
    return { summary: `"${obj.query}"` }
  }
  if (toolName === 'LSP' && typeof obj.operation === 'string') {
    const fp = typeof obj.filePath === 'string' ? ` ${obj.filePath}` : ''
    return { summary: `${obj.operation}${fp}` }
  }
  if (toolName === 'Skill' && typeof obj.skill === 'string') {
    return { summary: obj.args ? `${obj.skill} ${String(obj.args)}` : obj.skill }
  }
  const keys = Object.keys(obj)
  if (keys.length === 0) return { summary: '' }
  const firstVal = obj[keys[0]!]
  const preview =
    typeof firstVal === 'string'
      ? firstVal.slice(0, 60)
      : JSON.stringify(firstVal)?.slice(0, 60) ?? ''
  return { summary: `${keys[0]}: ${preview}` }
}

function extractLiveProgressText(
  progressMessages: readonly ProgressMessage[],
): string | null {
  const latest = progressMessages[progressMessages.length - 1]?.data as
    | Record<string, unknown>
    | undefined
  if (!latest || typeof latest !== 'object') return null
  if (typeof latest.output === 'string' && latest.output.trim()) {
    const lines = latest.output.trimEnd().split('\n')
    return lines.slice(-3).join('\n')
  }
  if (typeof latest.progressMessage === 'string' && latest.progressMessage) {
    return latest.progressMessage
  }
  return null
}

export const ToolUseMessageView = memo(function ToolUseMessageView({
  toolName,
  input,
  result,
  toolUseResult,
  progressMessages,
  isResolved,
  isActive = true,
  isError,
  verbose = false,
  width = 76,
  tools,
}: ToolUseMessageViewProps): React.ReactNode {
  const obj =
    input && typeof input === 'object'
      ? (input as Record<string, unknown>)
      : null

  // Chrome-free internal bookkeeping tools (hidden unless verbose or errored)
  if (!verbose && !isError && SILENT_INTERNAL_TOOLS.has(toolName)) {
    return null
  }

  // SendUserMessage (BriefTool): render directly as clean assistant Markdown
  if (toolName === 'SendUserMessage' && typeof obj?.message === 'string') {
    return (
      <Box flexDirection="row">
        <NoSelect fromLeftEdge minWidth={2} flexShrink={0}>
          <ThemedText>{BLACK_CIRCLE} </ThemedText>
        </NoSelect>
        <Box flexDirection="column" flexGrow={1} flexShrink={1}>
          <Markdown width={width}>{obj.message}</Markdown>
        </Box>
      </Box>
    )
  }

  // EnterPlanMode: concise v1 status without leaking internal LLM instructions
  if (toolName === 'EnterPlanMode' && !isError) {
    return (
      <Box flexDirection="column">
        <Box flexDirection="row">
          <ToolUseLoader
            isError={false}
            isUnresolved={!isResolved}
            shouldAnimate={!isResolved && isActive}
          />
          <ThemedText bold color="planMode">
            Entered plan mode
          </ThemedText>
        </Box>
        {isResolved ? (
          <MessageResponse>
            <ThemedText dimColor>
              Copilot is now exploring and designing an implementation approach.
            </ThemedText>
          </MessageResponse>
        ) : null}
      </Box>
    )
  }

  // ExitPlanMode: clean v1 plan approval block
  if (toolName === 'ExitPlanMode') {
    const planText =
      (typeof (toolUseResult as { plan?: unknown })?.plan === 'string'
        ? (toolUseResult as { plan: string }).plan
        : undefined) ??
      (typeof obj?.plan === 'string' ? obj.plan : '')
    const savedPlanPath =
      typeof (toolUseResult as { filePath?: unknown })?.filePath === 'string'
        ? (toolUseResult as { filePath: string }).filePath
        : undefined
    return (
      <Box flexDirection="column">
        <Box flexDirection="row">
          <ToolUseLoader
            isError={isError}
            isUnresolved={!isResolved}
            shouldAnimate={!isResolved && isActive}
          />
          <ThemedText bold>
            {isError
              ? 'Plan review'
              : isResolved
                ? "User approved Copilot's plan"
                : 'Reviewing plan…'}
          </ThemedText>
        </Box>
        {isResolved ? (
          isError ? (
            <FallbackToolUseRejectedMessage toolName="ExitPlanMode" />
          ) : planText || savedPlanPath ? (
            <MessageResponse>
              <Box flexDirection="column">
                {savedPlanPath ? (
                  <ThemedText dimColor>
                    Plan saved to: <FilePathLink filePath={savedPlanPath} /> ·
                    /plan to view
                  </ThemedText>
                ) : null}
                {planText ? (
                  <Markdown width={Math.max(20, width - 6)}>
                    {planText}
                  </Markdown>
                ) : null}
              </Box>
            </MessageResponse>
          ) : null
        ) : null}
      </Box>
    )
  }

  // AskUserQuestion: clean v1 Q -> A summary block
  if (toolName === 'AskUserQuestion') {
    const answers =
      ((toolUseResult as { answers?: Record<string, string> })?.answers ??
        (obj?.answers as Record<string, string> | undefined)) ||
      null
    const entries = answers ? Object.entries(answers) : []
    return (
      <Box flexDirection="column">
        <Box flexDirection="row">
          <ToolUseLoader
            isError={isError}
            isUnresolved={!isResolved}
            shouldAnimate={!isResolved && isActive}
          />
          <ThemedText bold>
            {isError
              ? 'User declined to answer questions'
              : isResolved
                ? "User answered Copilot's questions"
                : 'Asking user question…'}
          </ThemedText>
        </Box>
        {isResolved && !isError && entries.length > 0 ? (
          <MessageResponse>
            <Box flexDirection="column">
              {entries.map(([q, a]) => (
                <ThemedText key={q} dimColor>
                  · {q} → <ThemedText bold>{a}</ThemedText>
                </ThemedText>
              ))}
            </Box>
          </MessageResponse>
        ) : null}
      </Box>
    )
  }

  const matchedTool = tools?.find(t => t.name === toolName)
  const rawCustomName = matchedTool?.userFacingName?.(obj ?? undefined)
  if (rawCustomName === '' && !verbose && !isError) {
    return null
  }
  const badgeName = getV1BadgeName(toolName, obj, rawCustomName)
  const badgeBgColor = (
    matchedTool as
      | {
          userFacingNameBackgroundColor?: (
            input?: Record<string, unknown>,
          ) => ThemeColorKey | undefined
        }
      | undefined
  )?.userFacingNameBackgroundColor?.(obj ?? undefined)

  const customUseNode = matchedTool?.renderToolUseMessage?.(obj ?? {}, {
    verbose,
  }) as React.ReactNode
  const customTagNode = matchedTool?.renderToolUseTag?.(
    obj ?? {},
  ) as React.ReactNode

  const { summary, filePath } = summarizeToolInput(toolName, input)

  let liveProgressNode: React.ReactNode = null
  if (!isResolved) {
    if (matchedTool?.renderToolUseProgressMessage) {
      const rendered = matchedTool.renderToolUseProgressMessage(
        (progressMessages ?? []) as never,
        { verbose, tools },
      ) as React.ReactNode
      if (rendered) {
        liveProgressNode = rendered
      }
    } else if (progressMessages && progressMessages.length > 0) {
      const fallbackProgress = extractLiveProgressText(progressMessages)
      if (fallbackProgress) {
        liveProgressNode = (
          <MessageResponse>
            <ThemedText dimColor>{fallbackProgress}</ThemedText>
          </MessageResponse>
        )
      }
    }
  }

  return (
    <Box flexDirection="column">
      <Box flexDirection="row" flexWrap="wrap">
        <ToolUseLoader
          isError={isError}
          isUnresolved={!isResolved}
          shouldAnimate={!isResolved && isActive}
        />
        {badgeBgColor ? (
          <ThemedText bold color={badgeBgColor} inverse>
            {' '}
            {badgeName}{' '}
          </ThemedText>
        ) : (
          <ThemedText bold>{badgeName}</ThemedText>
        )}
        {customUseNode !== undefined && customUseNode !== null ? (
          <Box flexDirection="row">
            <ThemedText>(</ThemedText>
            {typeof customUseNode === 'string' ? (
              <ThemedText>{customUseNode}</ThemedText>
            ) : (
              customUseNode
            )}
            <ThemedText>)</ThemedText>
          </Box>
        ) : summary ? (
          <Box flexDirection="row">
            <ThemedText>(</ThemedText>
            {filePath ? (
              <>
                <FilePathLink filePath={filePath} />
                {toolName === 'NotebookEdit' &&
                typeof obj?.cell_id === 'string' ? (
                  <ThemedText dimColor>@{obj.cell_id}</ThemedText>
                ) : null}
                {(toolName === 'Read' || toolName === 'FileRead') &&
                typeof obj?.pages === 'string' ? (
                  <ThemedText dimColor> · pages {obj.pages}</ThemedText>
                ) : null}
              </>
            ) : (
              <ThemedText wrap="truncate-end">{summary}</ThemedText>
            )}
            <ThemedText>)</ThemedText>
          </Box>
        ) : null}
        {customTagNode ? <Box marginLeft={1}>{customTagNode}</Box> : null}
        {!isResolved &&
        isActive &&
        (toolName === 'Bash' || toolName === 'PowerShell') ? (
          <Box marginLeft={1}>
            <ThemedText dimColor>
              {process.env.TMUX
                ? '(ctrl+b ctrl+b to run in background)'
                : '(ctrl+b to run in background)'}
            </ThemedText>
          </Box>
        ) : null}
      </Box>
      {liveProgressNode}
      {result ? (
        <ToolResultMessageView
          toolName={toolName}
          input={input}
          result={result}
          toolUseResult={toolUseResult}
          progressMessages={progressMessages}
          matchedTool={matchedTool}
          verbose={verbose}
          width={width}
        />
      ) : null}
    </Box>
  )
})
