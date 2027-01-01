import React, { memo } from 'react'
import { BLACK_CIRCLE } from '../../constants/figures.js'
import { TEARDROP_ASTERISK } from '../../constants/figures.js'
import { Box } from '../../ink/components/box.js'
import { NoSelect } from '../../ink/components/no_select.js'
import type { Tools } from '../../tool.js'
import {
  type AgentUiOutput,
  type AgentUiProgress,
  type GroupedAgentToolUseEntry,
  renderGroupedAgentToolUse,
} from '../../tools/agent_tool/ui.js'
import type { BetaContentBlock, ToolUseBlockParam } from '../../types/llm_ir.js'
import type { AssistantMessage, ProgressMessage } from '../../types/message.js'
import type { ToolResultLookup } from '../../utilities/group_tool_uses.js'
import { ThemedText } from '../design_system/themed_text.js'
import { Markdown, StreamingMarkdown } from '../markdown.js'
import { MessageModel } from '../message_model.js'
import { MessageTimestamp } from '../message_timestamp.js'
import { ThinkingMessageView } from './thinking_message_view.js'
import { ToolUseMessageView } from './tool_use_message_view.js'

function isAgentToolBlock(
  block: BetaContentBlock | undefined,
): block is Extract<BetaContentBlock, { type: 'tool_use' }> {
  return (
    block?.type === 'tool_use' &&
    (block.name === 'Agent' || block.name === 'Task')
  )
}

export type AssistantMessageViewProps = {
  message: AssistantMessage
  toolResults: ToolResultLookup
  width?: number
  isStreaming?: boolean
  verbose?: boolean
  showModel?: boolean
  showTimestamp?: boolean
  tools?: Tools
}

export const AssistantMessageView = memo(function AssistantMessageView({
  message,
  toolResults,
  width = 80,
  isStreaming = false,
  verbose = false,
  showModel = false,
  showTimestamp = false,
  tools,
}: AssistantMessageViewProps): React.ReactNode {
  if (message.isMeta) return null

  const content = message.message.content
  if (!Array.isArray(content) || content.length === 0) return null

  const contentWidth = Math.max(20, width - 4)
  let renderedCount = 0
  const nodes: React.ReactNode[] = []

  for (let idx = 0; idx < content.length; idx++) {
    const block = content[idx]!

    if (block.type === 'redacted_thinking') {
      const topGap = renderedCount > 0 ? 1 : 0
      renderedCount++
      nodes.push(
        <Box key={`redacted-thinking-${idx}`} marginTop={topGap}>
          <ThemedText dimColor italic>
            {TEARDROP_ASTERISK} Thinking…
          </ThemedText>
        </Box>,
      )
      continue
    }

    if (block.type === 'thinking') {
      if (!block.thinking.trim()) continue
      const topGap = renderedCount > 0 ? 1 : 0
      renderedCount++
      nodes.push(
        <Box key={`thinking-${idx}`} marginTop={topGap}>
          <ThinkingMessageView
            thinking={block.thinking}
            verbose={verbose}
            isStreaming={isStreaming}
            noTopMargin={true}
          />
        </Box>,
      )
      continue
    }

    if (block.type === 'text') {
      const text = block.text
      if (!text.trim()) continue
      const topGap = renderedCount > 0 ? 1 : 0
      renderedCount++
      nodes.push(
        <Box key={`text-${idx}`} flexDirection="row" marginTop={topGap}>
          <NoSelect fromLeftEdge minWidth={2} flexShrink={0}>
            <ThemedText color={message.isApiErrorMessage ? 'error' : 'text'}>
              {BLACK_CIRCLE}{' '}
            </ThemedText>
          </NoSelect>
          <Box flexDirection="column" flexGrow={1} flexShrink={1}>
            {message.isApiErrorMessage ? (
              <ThemedText color="error">{text}</ThemedText>
            ) : isStreaming ? (
              <StreamingMarkdown width={contentWidth} isStreaming={true}>
                {text}
              </StreamingMarkdown>
            ) : (
              <Markdown width={contentWidth}>{text}</Markdown>
            )}
          </Box>
        </Box>,
      )
      continue
    }

    if (block.type === 'tool_use') {
      if (!verbose && isAgentToolBlock(block)) {
        const agentRun: Array<Extract<BetaContentBlock, { type: 'tool_use' }>> =
          [block]
        while (
          idx + 1 < content.length &&
          isAgentToolBlock(content[idx + 1])
        ) {
          agentRun.push(
            content[idx + 1] as Extract<BetaContentBlock, { type: 'tool_use' }>,
          )
          idx++
        }
        if (agentRun.length >= 2) {
          const entries: GroupedAgentToolUseEntry[] = agentRun.map(b => {
            const result = toolResults.resultsById.get(b.id)
            const toolUseResult = toolResults.toolUseResultById?.get(b.id)
            const progressMessages = (toolResults.progressById?.get(b.id) ??
              []) as ProgressMessage<AgentUiProgress>[]
            const isResolved = toolResults.resolvedIds.has(b.id)
            const isError = toolResults.erroredIds.has(b.id)
            return {
              param: b as unknown as ToolUseBlockParam,
              isResolved,
              isError,
              isInProgress: !isResolved,
              progressMessages,
              ...(result
                ? {
                    result: {
                      param: result,
                      output: (toolUseResult ?? {}) as
                        | AgentUiOutput
                        | { status?: string },
                    },
                  }
                : {}),
            }
          })
          const groupedNode = renderGroupedAgentToolUse(entries, {
            shouldAnimate: entries.some(e => e.isInProgress),
            tools: tools ?? [],
          })
          if (groupedNode) {
            const topGap = renderedCount > 0 ? 1 : 0
            renderedCount++
            nodes.push(
              <Box
                key={`agent-group-${agentRun[0]!.id || idx}`}
                marginTop={topGap}
              >
                {groupedNode}
              </Box>,
            )
            continue
          }
        }
      }

      const result = toolResults.resultsById.get(block.id)
      const toolUseResult = toolResults.toolUseResultById?.get(block.id)
      const progressMessages = toolResults.progressById?.get(block.id)
      const isResolved = toolResults.resolvedIds.has(block.id)
      const isError = toolResults.erroredIds.has(block.id)
      const isActiveTool =
        !isResolved &&
        (toolResults.activeToolUseId === undefined ||
          toolResults.activeToolUseId === block.id)
      const topGap = renderedCount > 0 ? 1 : 0
      renderedCount++
      nodes.push(
        <Box key={block.id || `tool-${idx}`} marginTop={topGap}>
          <ToolUseMessageView
            toolName={block.name}
            toolUseId={block.id}
            input={block.input}
            result={result}
            toolUseResult={toolUseResult}
            progressMessages={progressMessages}
            isResolved={isResolved}
            isActive={isActiveTool}
            isError={isError}
            verbose={verbose}
            width={contentWidth}
            tools={tools}
          />
        </Box>,
      )
    }
  }

  return (
    <Box flexDirection="column" marginTop={1} gap={0}>
      {nodes}

      {showModel || showTimestamp ? (
        <Box flexDirection="row" gap={1} marginLeft={2}>
          {showModel ? <MessageModel model={message.message.model} /> : null}
          {showTimestamp ? (
            <MessageTimestamp timestamp={message.timestamp} />
          ) : null}
        </Box>
      ) : null}
    </Box>
  )
})
