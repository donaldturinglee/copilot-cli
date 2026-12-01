import React from 'react'
import { MessageResponse } from '../../components/message_response.js'
import { stringWidth, Text } from '../../ink.js'
import { truncate } from '../../utilities/truncate.js'
import type { TaskStopOutput } from './task_stop_tool.js'

const MAX_COMMAND_DISPLAY_LINES = 2
const MAX_COMMAND_DISPLAY_CHARS = 160

export function renderToolUseMessage(): React.ReactNode {
  return ''
}

function truncateCommand(command: string): string {
  const lines = command.split('\n')
  let truncated = command
  if (lines.length > MAX_COMMAND_DISPLAY_LINES) {
    truncated = lines.slice(0, MAX_COMMAND_DISPLAY_LINES).join('\n')
  }
  if (stringWidth(truncated) > MAX_COMMAND_DISPLAY_CHARS) {
    truncated = truncate(truncated, MAX_COMMAND_DISPLAY_CHARS, { ellipsis: '' })
  }
  return truncated.trim()
}

export function renderToolResultMessage(
  output: TaskStopOutput,
  _progressMessagesForMessage: unknown[],
  options: Record<string, unknown>,
): React.ReactNode {
  const verbose = Boolean(options?.verbose)
  const rawCommand = output.command ?? ''
  const command = verbose ? rawCommand : truncateCommand(rawCommand)
  const suffix = command !== rawCommand ? '… · stopped' : ' · stopped'

  return (
    <MessageResponse>
      <Text>
        {command}
        {suffix}
      </Text>
    </MessageResponse>
  )
}
