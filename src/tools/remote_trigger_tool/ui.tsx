/**
 * Ink TUI renderers for `RemoteTriggerTool`.
 */

import React from 'react'
import { MessageResponse } from '../../components/message_response.js'
import { Text } from '../../ink/components/text.js'
import { countCharInString } from '../../utilities/string_utils.js'
import type {
  RemoteTriggerInput,
  RemoteTriggerOutput,
} from './remote_trigger_tool.js'

export function renderToolUseMessage(
  input: Partial<RemoteTriggerInput>,
): React.ReactNode {
  return `${input.action ?? ''}${input.trigger_id ? ` ${input.trigger_id}` : ''}`
}

export function renderToolResultMessage(
  output: RemoteTriggerOutput,
): React.ReactNode {
  const lines = countCharInString(output.json, '\n') + 1
  return (
    <MessageResponse>
      <Text>
        HTTP {output.status} <Text dimColor>({lines} lines)</Text>
      </Text>
    </MessageResponse>
  )
}
