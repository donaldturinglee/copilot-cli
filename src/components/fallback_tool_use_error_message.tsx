import React, { memo } from 'react'
import { Box } from '../ink/components/box.js'
import { ThemedText } from './design_system/themed_text.js'
import { MessageResponse } from './message_response.js'

export type FallbackToolUseErrorMessageProps = {
  message: string
  verbose?: boolean
}

const MAX_ERROR_LINES = 10

function cleanToolErrorText(raw: string): string {
  const innerMatch = /<tool_use_error>([\s\S]*?)<\/tool_use_error>/i.exec(raw)
  const extracted = innerMatch ? innerMatch[1]! : raw
  const stripped = extracted
    .replace(/<sandbox_violations>[\s\S]*?<\/sandbox_violations>/gi, '')
    .replace(/<\/?tool_use_error>/gi, '')
    .trim()
  if (!stripped) return 'Error: Tool execution failed'
  return /^error:/i.test(stripped) ? stripped : `Error: ${stripped}`
}

export const FallbackToolUseErrorMessage = memo(
  function FallbackToolUseErrorMessage({
    message,
    verbose = false,
  }: FallbackToolUseErrorMessageProps): React.ReactNode {
    const cleaned = cleanToolErrorText(message)
    const lines = cleaned.split('\n')
    const visible = verbose ? lines : lines.slice(0, MAX_ERROR_LINES)
    const hidden = lines.length - visible.length

    return (
      <MessageResponse>
        <Box flexDirection="column">
          {visible.map((line, i) => (
            <ThemedText key={i} color="error">
              {line}
            </ThemedText>
          ))}
          {hidden > 0 ? (
            <ThemedText dimColor>
              … +{hidden} more {hidden === 1 ? 'line' : 'lines'} (ctrl+o to
              expand)
            </ThemedText>
          ) : null}
        </Box>
      </MessageResponse>
    )
  },
)
