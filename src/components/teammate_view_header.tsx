import React from 'react'
import { Box } from '../ink/components/box.js'
import { ThemedText } from './design_system/themed_text.js'

export interface TeammateViewHeaderProps {
  agentName: string
  teamName?: string
  status?: string
  onExitView?: () => void
}

/**
 * Header banner rendered when inspecting an individual in-process teammate transcript.
 */
export function TeammateViewHeader({
  agentName,
  teamName,
  status = 'running',
}: TeammateViewHeaderProps): React.ReactNode {
  return (
    <Box flexDirection="row" gap={1} paddingX={1}>
      <ThemedText bold color="claude">
        Viewing @{agentName}
      </ThemedText>
      {teamName ? <ThemedText dimColor>({teamName})</ThemedText> : null}
      <ThemedText dimColor>· {status} · Esc to return to leader</ThemedText>
    </Box>
  )
}
