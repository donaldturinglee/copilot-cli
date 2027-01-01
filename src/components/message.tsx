import React, { memo } from 'react'
import { FIGURES } from '../constants/figures.js'
import { Box } from '../ink/components/box.js'
import { NoSelect } from '../ink/components/no_select.js'
import type { Tools } from '../tool.js'
import type { AttachmentMessage, Message } from '../types/message.js'
import type { ToolResultLookup } from '../utilities/group_tool_uses.js'
import { ThemedText } from './design_system/themed_text.js'
import { FilePathLink } from './file_path_link.js'
import { MessageResponse } from './message_response.js'
import { AssistantMessageView } from './messages/assistant_message_view.js'
import { ProgressMessageView } from './messages/progress_message_view.js'
import { SystemMessageView } from './messages/system_message_view.js'
import { UserMessageView } from './messages/user_message_view.js'

function AttachmentMessageView({
  message,
  verbose = false,
}: {
  message: AttachmentMessage
  verbose?: boolean
}): React.ReactNode {
  const att = message.attachment as {
    type?: string
    files?: Array<{ uri?: string; path?: string; diagnostics?: unknown[] }>
    isNew?: boolean
    content?: unknown
    reason?: string
    maxTurns?: number
    turnCount?: number
    blockingError?: { command?: string; blockingError?: string }
    memories?: Array<{ path: string }>
    prompt?: unknown
  }

  switch (att.type) {
    case 'diagnostics': {
      const files = Array.isArray(att.files) ? att.files : []
      const count = files.reduce(
        (acc, f) =>
          acc + (Array.isArray(f.diagnostics) ? f.diagnostics.length : 0),
        0,
      )
      if (count === 0) return null
      return (
        <MessageResponse>
          <ThemedText color="warning">
            {FIGURES.warning} {count} new diagnostic{count === 1 ? '' : 's'} in{' '}
            {files.length} file{files.length === 1 ? '' : 's'}
          </ThemedText>
        </MessageResponse>
      )
    }
    case 'nested_memory': {
      const info = att.content as { path?: string } | undefined
      if (!info?.path) return null
      return (
        <MessageResponse>
          <ThemedText dimColor>
            Loaded memory <FilePathLink filePath={info.path} />
          </ThemedText>
        </MessageResponse>
      )
    }
    case 'hook_blocking_error': {
      const errText = att.blockingError?.blockingError
      if (!errText) return null
      return (
        <MessageResponse>
          <ThemedText color="error">{errText}</ThemedText>
        </MessageResponse>
      )
    }
    case 'hook_stopped_continuation':
      return (
        <MessageResponse>
          <ThemedText color="warning">
            {att.reason || 'Continuation stopped by hook.'}
          </ThemedText>
        </MessageResponse>
      )
    case 'max_turns_reached':
      return (
        <Box marginLeft={2}>
          <ThemedText color="warning">
            Reached max turns ({att.turnCount ?? att.maxTurns ?? 0})
          </ThemedText>
        </Box>
      )
    case 'queued_command': {
      if (typeof att.prompt !== 'string' || !att.prompt.trim()) return null
      return (
        <Box flexDirection="row" marginTop={1}>
          <NoSelect fromLeftEdge>
            <ThemedText color="subtle">{FIGURES.pointer} </ThemedText>
          </NoSelect>
          <ThemedText dimColor>{att.prompt.trim()}</ThemedText>
        </Box>
      )
    }
    case 'relevant_memories': {
      if (!verbose || !Array.isArray(att.memories) || att.memories.length === 0) {
        return null
      }
      return (
        <MessageResponse>
          <ThemedText dimColor>
            Recalled {att.memories.length} relevant memor
            {att.memories.length === 1 ? 'y' : 'ies'}
          </ThemedText>
        </MessageResponse>
      )
    }
    default:
      return null
  }
}

export type MessageViewProps = {
  message: Message
  toolResults: ToolResultLookup
  width?: number
  isStreaming?: boolean
  verbose?: boolean
  showTimestamps?: boolean
  showModel?: boolean
  isHighlighted?: boolean
  tools?: Tools
}

export const MessageView = memo(function MessageView({
  message,
  toolResults,
  width = 80,
  isStreaming = false,
  verbose = false,
  showTimestamps = false,
  showModel = false,
  isHighlighted = false,
  tools,
}: MessageViewProps): React.ReactNode {
  switch (message.type) {
    case 'user':
      return (
        <UserMessageView
          message={message}
          width={width}
          showTimestamp={showTimestamps}
          isHighlighted={isHighlighted}
          verbose={verbose}
        />
      )
    case 'assistant':
      return (
        <AssistantMessageView
          message={message}
          toolResults={toolResults}
          width={width}
          isStreaming={isStreaming}
          verbose={verbose}
          showModel={showModel}
          showTimestamp={showTimestamps}
          tools={tools}
        />
      )
    case 'system':
      return (
        <SystemMessageView
          message={message}
          width={width}
          verbose={verbose}
        />
      )
    case 'progress':
      if (
        (message.toolUseId && toolResults.toolUseIds?.has(message.toolUseId)) ||
        (message.parentToolUseId &&
          toolResults.toolUseIds?.has(message.parentToolUseId))
      ) {
        return null
      }
      return <ProgressMessageView message={message} />
    case 'attachment':
      return <AttachmentMessageView message={message} verbose={verbose} />
  }
})
