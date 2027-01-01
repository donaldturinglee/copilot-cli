import React, { memo } from 'react'
import { BLACK_CIRCLE, FIGURES } from '../../constants/figures.js'
import { Ansi } from '../../ink/components/ansi.js'
import { Box } from '../../ink/components/box.js'
import { NoSelect } from '../../ink/components/no_select.js'
import type { UserMessage } from '../../types/message.js'
import { parseDisplayTags } from '../../utilities/display_tags.js'
import { ClickableImageRef } from '../clickable_image_ref.js'
import { CompactSummary } from '../compact_summary.js'
import { ThemedBox } from '../design_system/themed_box.js'
import { ThemedText } from '../design_system/themed_text.js'
import { Markdown } from '../markdown.js'
import { MessageResponse } from '../message_response.js'
import { MessageTimestamp } from '../message_timestamp.js'

const MAX_USER_DISPLAY_CHARS = 10_000
const HEAD_TAIL_CHARS = 2_500

function capLargeUserText(text: string): string {
  if (text.length <= MAX_USER_DISPLAY_CHARS) return text
  const head = text.slice(0, HEAD_TAIL_CHARS)
  const tail = text.slice(-HEAD_TAIL_CHARS)
  const omittedLines = text
    .slice(HEAD_TAIL_CHARS, -HEAD_TAIL_CHARS)
    .split('\n').length
  return `${head}\n… +${omittedLines} lines …\n${tail}`
}

export type UserMessageViewProps = {
  message: UserMessage
  width?: number
  showTimestamp?: boolean
  isHighlighted?: boolean
  verbose?: boolean
}

function extractUserTextParts(message: UserMessage): {
  text: string
  imageCount: number
  hasOnlyToolResults: boolean
} {
  const content = message.message.content
  if (typeof content === 'string') {
    return { text: content, imageCount: 0, hasOnlyToolResults: false }
  }
  if (!Array.isArray(content) || content.length === 0) {
    return { text: '', imageCount: 0, hasOnlyToolResults: false }
  }
  let imageCount = 0
  let nonToolResult = false
  const texts: string[] = []
  for (const block of content) {
    if (block.type === 'text') {
      nonToolResult = true
      texts.push(block.text)
    } else if (block.type === 'image') {
      nonToolResult = true
      imageCount++
    }
  }
  return {
    text: texts.join('\n'),
    imageCount,
    hasOnlyToolResults: !nonToolResult,
  }
}

export const UserMessageView = memo(function UserMessageView({
  message,
  width = 80,
  showTimestamp = false,
  isHighlighted = false,
  verbose = false,
}: UserMessageViewProps): React.ReactNode {
  if (message.isMeta) return null

  if (message.isCompactSummary) {
    const raw =
      typeof message.message.content === 'string'
        ? message.message.content
        : ''
    return (
      <CompactSummary
        messagesSummarized={message.summarizeMetadata?.messagesSummarized}
        summaryText={verbose ? raw : undefined}
        width={Math.min(width, 72)}
      />
    )
  }

  const { text, imageCount, hasOnlyToolResults } = extractUserTextParts(message)
  if (hasOnlyToolResults) return null

  const parsed = parseDisplayTags(text)

  if (parsed.taskNotification) {
    const { taskId, status, summary } = parsed.taskNotification
    const badgeColor =
      status === 'failed' || status === 'error'
        ? 'error'
        : status === 'completed'
          ? 'success'
          : 'suggestion'
    return (
      <Box flexDirection="column" marginTop={1}>
        <Box flexDirection="row">
          <NoSelect fromLeftEdge minWidth={2} flexShrink={0}>
            <ThemedText color={badgeColor}>{BLACK_CIRCLE} </ThemedText>
          </NoSelect>
          <ThemedText bold>{summary}</ThemedText>
          {taskId ? <ThemedText dimColor> ({taskId})</ThemedText> : null}
        </Box>
      </Box>
    )
  }

  if (parsed.teammateMessage) {
    const { teammateId, summary, content } = parsed.teammateMessage
    return (
      <Box flexDirection="column" marginTop={1}>
        <Box flexDirection="row">
          <NoSelect fromLeftEdge minWidth={2} flexShrink={0}>
            <ThemedText color="suggestion">{BLACK_CIRCLE} </ThemedText>
          </NoSelect>
          <ThemedText bold color="suggestion">
            @{teammateId}
          </ThemedText>
          {summary ? <ThemedText dimColor> · {summary}</ThemedText> : null}
        </Box>
        {content ? (
          <MessageResponse>
            <Markdown width={Math.max(20, width - 6)}>{content}</Markdown>
          </MessageResponse>
        ) : null}
      </Box>
    )
  }

  if (parsed.memoryInput) {
    return (
      <Box flexDirection="column" marginTop={1}>
        <ThemedBox
          paddingRight={1}
          backgroundColor={
            isHighlighted ? 'messageActionsBackground' : 'memoryBackgroundColor'
          }
          flexDirection="row"
          justifyContent="space-between"
        >
          <Box flexDirection="row">
            <NoSelect fromLeftEdge>
              <ThemedText color="remember"># </ThemedText>
            </NoSelect>
            <ThemedText color="text">{parsed.memoryInput}</ThemedText>
          </Box>
          {showTimestamp ? (
            <MessageTimestamp timestamp={message.timestamp} />
          ) : null}
        </ThemedBox>
        <MessageResponse>
          <ThemedText dimColor>Saved to memory</ThemedText>
        </MessageResponse>
      </Box>
    )
  }

  if (parsed.isSkillFormat && parsed.commandName) {
    const cleanSkill = parsed.commandName.replace(/^\//, '')
    return (
      <Box flexDirection="column" marginTop={1}>
        <Box flexDirection="row">
          <NoSelect fromLeftEdge minWidth={2} flexShrink={0}>
            <ThemedText color="text">{BLACK_CIRCLE} </ThemedText>
          </NoSelect>
          <ThemedText bold>Skill</ThemedText>
          <ThemedText>({cleanSkill})</ThemedText>
        </Box>
      </Box>
    )
  }

  const hasVisibleOutput =
    Boolean(parsed.plainText) ||
    Boolean(parsed.commandName) ||
    Boolean(parsed.localStdout) ||
    Boolean(parsed.localStderr) ||
    Boolean(parsed.bashStdout) ||
    Boolean(parsed.bashStderr) ||
    imageCount > 0

  if (!hasVisibleOutput) return null

  const isBashInput = Boolean(parsed.commandName?.startsWith('!'))
  const combinedPromptLine = [
    parsed.commandName,
    parsed.commandArgs,
    parsed.plainText,
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <Box flexDirection="column" marginTop={1}>
      {isBashInput ? (
        <ThemedBox
          paddingRight={1}
          backgroundColor={
            isHighlighted
              ? 'messageActionsBackground'
              : 'bashMessageBackgroundColor'
          }
          flexDirection="row"
          justifyContent="space-between"
        >
          <Box flexDirection="row">
            <NoSelect fromLeftEdge>
              <ThemedText color="bashBorder">! </ThemedText>
            </NoSelect>
            <ThemedText color="text">
              {parsed.commandName!.slice(1)}
            </ThemedText>
          </Box>
          {showTimestamp ? (
            <MessageTimestamp timestamp={message.timestamp} />
          ) : null}
        </ThemedBox>
      ) : combinedPromptLine || imageCount > 0 ? (
        <ThemedBox
          paddingRight={1}
          backgroundColor={
            isHighlighted ? 'messageActionsBackground' : 'userMessageBackground'
          }
          flexDirection="row"
          justifyContent="space-between"
        >
          <Box flexDirection="column" flexShrink={1}>
            {combinedPromptLine ? (
              <Box flexDirection="row">
                <NoSelect fromLeftEdge>
                  <ThemedText color={isHighlighted ? 'suggestion' : 'subtle'}>
                    {FIGURES.pointer}{' '}
                  </ThemedText>
                </NoSelect>
                <ThemedText color="text">
                  {capLargeUserText(combinedPromptLine)}
                </ThemedText>
              </Box>
            ) : null}
            {imageCount > 0 ? (
              <Box flexDirection="row" gap={1}>
                {(message.imagePasteIds && message.imagePasteIds.length > 0
                  ? message.imagePasteIds
                  : Array.from({ length: imageCount }, (_, i) => i + 1)
                ).map(id => (
                  <ClickableImageRef key={id} id={id} />
                ))}
              </Box>
            ) : null}
          </Box>
          {showTimestamp ? (
            <MessageTimestamp timestamp={message.timestamp} />
          ) : null}
        </ThemedBox>
      ) : null}

      {parsed.localStdout ? (
        <MessageResponse>
          {/\x1b\[/.test(parsed.localStdout) ? (
            <Ansi>{parsed.localStdout.trimEnd()}</Ansi>
          ) : (
            <Markdown width={Math.max(20, width - 6)}>
              {parsed.localStdout.trimEnd()}
            </Markdown>
          )}
        </MessageResponse>
      ) : null}

      {parsed.localStderr ? (
        <MessageResponse>
          <ThemedText color="error">{parsed.localStderr.trimEnd()}</ThemedText>
        </MessageResponse>
      ) : null}

      {parsed.bashStdout ? (() => {
        const trimmed = parsed.bashStdout.trimEnd()
        const lines = trimmed.split('\n')
        const MAX_INLINE_BASH_LINES = 15
        if (!verbose && lines.length > MAX_INLINE_BASH_LINES) {
          const shown = lines.slice(0, MAX_INLINE_BASH_LINES).join('\n')
          const hidden = lines.length - MAX_INLINE_BASH_LINES
          return (
            <MessageResponse>
              <Box flexDirection="column">
                <Ansi>{shown}</Ansi>
                <ThemedText dimColor>
                  {FIGURES.ellipsis} +{hidden} lines (ctrl+o to expand)
                </ThemedText>
              </Box>
            </MessageResponse>
          )
        }
        return (
          <MessageResponse>
            <Ansi>{trimmed}</Ansi>
          </MessageResponse>
        )
      })() : null}

      {parsed.bashStderr ? (() => {
        const trimmed = parsed.bashStderr.trimEnd()
        const lines = trimmed.split('\n')
        const MAX_INLINE_BASH_LINES = 15
        if (!verbose && lines.length > MAX_INLINE_BASH_LINES) {
          const shown = lines.slice(0, MAX_INLINE_BASH_LINES).join('\n')
          const hidden = lines.length - MAX_INLINE_BASH_LINES
          return (
            <MessageResponse>
              <Box flexDirection="column">
                <ThemedText color="error">{shown}</ThemedText>
                <ThemedText dimColor>
                  {FIGURES.ellipsis} +{hidden} lines (ctrl+o to expand)
                </ThemedText>
              </Box>
            </MessageResponse>
          )
        }
        return (
          <MessageResponse>
            <ThemedText color="error">{trimmed}</ThemedText>
          </MessageResponse>
        )
      })() : null}
    </Box>
  )
})
