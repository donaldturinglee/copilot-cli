import React from 'react'
import { Box } from '../../ink/components/box.js'
import { Text } from '../../ink/components/text.js'
import type { ComputerUseActionKind } from './types.js'

export const COMPUTER_USE_ABORT_HINT =
  'Press Esc twice to abort Computer Use'

export type ComputerUseSessionBannerProps = {
  active?: boolean
  sessionId?: string
  currentAction?: ComputerUseActionKind | string
  aborted?: boolean
  children?: React.ReactNode
}

export function ComputerUseSessionBanner({
  active = true,
  sessionId,
  currentAction,
  aborted = false,
  children,
}: ComputerUseSessionBannerProps): React.ReactNode {
  if (!active && !aborted) {
    return children ?? null
  }

  return (
    <Box flexDirection="column" gap={1}>
      <Box
        borderStyle="round"
        borderColor={aborted ? 'red' : 'yellow'}
        paddingX={1}
        flexDirection="row"
        justifyContent="space-between"
        gap={2}
      >
        <Box flexDirection="row" gap={1}>
          <Text color={aborted ? 'red' : 'yellow'} bold>
            {aborted
              ? '■ Computer Use Aborted'
              : '● Computer Use Active — GUI Control Enabled'}
          </Text>
          {sessionId ? <Text dimColor>({sessionId})</Text> : null}
          {!aborted && currentAction ? (
            <Text color="cyan">[{currentAction}]</Text>
          ) : null}
        </Box>
        <Text dimColor>{COMPUTER_USE_ABORT_HINT}</Text>
      </Box>
      {children ? <Box flexDirection="column">{children}</Box> : null}
    </Box>
  )
}
