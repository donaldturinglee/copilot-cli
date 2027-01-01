import React, { memo } from 'react'
import { InterruptedByUser } from './interrupted_by_user.js'
import { MessageResponse } from './message_response.js'

export type FallbackToolUseRejectedMessageProps = {
  toolName?: string
  reason?: string
}

export const FallbackToolUseRejectedMessage = memo(
  function FallbackToolUseRejectedMessage(
    _props: FallbackToolUseRejectedMessageProps,
  ): React.ReactNode {
    return (
      <MessageResponse height={1}>
        <InterruptedByUser />
      </MessageResponse>
    )
  },
)
