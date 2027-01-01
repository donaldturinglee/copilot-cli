import React from 'react'
import { Pane } from '../../components/design_system/pane.js'
import { ThemedText } from '../../components/design_system/themed_text.js'
import { Box } from '../../ink/components/box.js'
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
      <Pane color={aborted ? 'error' : 'warning'}>
        <Box
          flexDirection="row"
          flexWrap="wrap"
          justifyContent="space-between"
          gap={2}
        >
          <Box flexDirection="row" gap={1}>
            <ThemedText color={aborted ? 'error' : 'warning'} bold>
              {aborted
                ? '■ Computer Use Aborted'
                : '● Computer Use Active — GUI Control Enabled'}
            </ThemedText>
            {sessionId ? <ThemedText dimColor>({sessionId})</ThemedText> : null}
            {!aborted && currentAction ? (
              <ThemedText color="suggestion">[{currentAction}]</ThemedText>
            ) : null}
          </Box>
          <ThemedText dimColor>{COMPUTER_USE_ABORT_HINT}</ThemedText>
        </Box>
      </Pane>
      {children ? <Box flexDirection="column">{children}</Box> : null}
    </Box>
  )
}
