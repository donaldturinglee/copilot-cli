import React from 'react'
import { MessageResponse } from '../../components/message_response.js'
import { Text } from '../../ink.js'
import { truncateToWidth } from '../../utilities/truncate.js'
import type { SendMessageOutput } from './send_message_tool.js'

export function renderSendMessageUseMessage(input: {
  to?: string
  recipient?: string
  type?: string
  summary?: string
}): React.ReactNode {
  const target =
    input.to ?? input.recipient ?? (input.type === 'broadcast' ? '*' : '')
  if (target === '*') {
    return 'broadcast to team'
  }
  if (target) {
    return `to ${target}${input.summary ? `: ${truncateToWidth(input.summary, 48)}` : ''}`
  }
  return input.type ?? 'message'
}

export function renderSendMessageResultMessage(
  output: SendMessageOutput,
): React.ReactNode {
  return (
    <MessageResponse>
      <Text>{output.message}</Text>
    </MessageResponse>
  )
}
