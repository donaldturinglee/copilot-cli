/**
 * Ink TUI rendering hooks for `MCPTool` invocations, live progress bars, and
 * large-token result warnings.
 */

import React from 'react'
import { ProgressBar } from '../../components/design_system/progress_bar.js'
import { ThemedText } from '../../components/design_system/themed_text.js'
import { MessageResponse } from '../../components/message_response.js'
import { FIGURES } from '../../constants/figures.js'
import { Box } from '../../ink/components/box.js'
import type { ProgressMessage } from '../../types/message.js'
import type { McpProgress } from '../../types/tools.js'
import type { McpToolInput, McpToolOutput } from './mcp_tool.js'

const LARGE_TOKEN_WARNING_CHARS = 40_000 // ~10,000 tokens

/**
 * Renders the compact parameter preview for an MCP tool call.
 */
export function renderMcpToolUseMessage(
  input: Partial<McpToolInput>,
): React.ReactNode {
  const entries = Object.entries(input ?? {})
  if (entries.length === 0) {
    return null
  }
  const summary = entries
    .map(([k, v]) => {
      const str = typeof v === 'string' ? JSON.stringify(v) : JSON.stringify(v)
      return `${k}: ${str.length > 80 ? `${str.slice(0, 77)}…` : str}`
    })
    .join(', ')
  return <ThemedText>{summary}</ThemedText>
}

/**
 * Renders live MCP progress notifications with `<ProgressBar>` when total is known.
 */
export function renderMcpToolProgressMessage(
  progressMessages: ProgressMessage<McpProgress>[],
): React.ReactNode {
  const latest = progressMessages[progressMessages.length - 1]?.data
  if (!latest) {
    return (
      <MessageResponse>
        <ThemedText dimColor>Running…</ThemedText>
      </MessageResponse>
    )
  }
  const ratio =
    latest.progress !== undefined && latest.total && latest.total > 0
      ? Math.min(1, Math.max(0, latest.progress / latest.total))
      : null

  return (
    <MessageResponse>
      <Box flexDirection="row" gap={1}>
        {ratio !== null ? (
          <ProgressBar ratio={ratio} width={16} showPercentage />
        ) : null}
        <ThemedText dimColor>
          {latest.progressMessage ??
            `${latest.serverName}:${latest.toolName} (${latest.status})`}
        </ThemedText>
      </Box>
    </MessageResponse>
  )
}

/**
 * Renders the completed MCP tool result summary with multi-line output,
 * `[Image]` blocks, and an optional >10k-token badge.
 */
export function renderMcpToolResultMessage(
  output: McpToolOutput,
  _progress?: unknown,
  options?: { verbose?: boolean },
): React.ReactNode {
  const verbose = options?.verbose ?? false
  const textBlocks: string[] = []
  let imageCount = 0
  let textChars = 0

  for (const block of output.content) {
    if (block.type === 'text') {
      textChars += block.text.length
      if (block.text.trim().length > 0) {
        textBlocks.push(block.text.trimEnd())
      }
    } else if (block.type === 'image') {
      imageCount++
    }
  }

  const approxTokens = Math.ceil(textChars / 4)
  const combinedLines = textBlocks.join('\n').split('\n').filter((_, i, a) => a.length > 1 || a[0] !== '')
  const maxLines = verbose ? combinedLines.length : 8
  const visibleLines = combinedLines.slice(0, maxLines)
  const hiddenLines = combinedLines.length - visibleLines.length

  return (
    <MessageResponse>
      <Box flexDirection="column">
        {visibleLines.map((line, idx) => (
          <ThemedText
            key={idx}
            color={output.isError ? 'error' : undefined}
            dimColor={!output.isError && !verbose}
          >
            {line}
          </ThemedText>
        ))}
        {hiddenLines > 0 ? (
          <ThemedText dimColor>
            … +{hiddenLines} more {hiddenLines === 1 ? 'line' : 'lines'} (ctrl+o
            to expand)
          </ThemedText>
        ) : null}
        {imageCount > 0 ? (
          <ThemedText dimColor>
            {Array.from({ length: imageCount }, () => '[Image]').join(' ')}
          </ThemedText>
        ) : null}
        {visibleLines.length === 0 && imageCount === 0 ? (
          <ThemedText dimColor>(No content)</ThemedText>
        ) : null}
        {textChars > LARGE_TOKEN_WARNING_CHARS ? (
          <ThemedText color="warning">
            {FIGURES.warning} Large MCP output (~
            {approxTokens.toLocaleString()} tokens)
          </ThemedText>
        ) : null}
      </Box>
    </MessageResponse>
  )
}
