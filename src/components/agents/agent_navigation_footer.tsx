import React from 'react'
import { Box } from '../../ink/components/box.js'
import { ThemedText } from '../design_system/themed_text.js'

export interface AgentNavigationFooterProps {
  instructions?: string
}

/**
 * Consistent keyboard hint footer for `/agents` views.
 */
export function AgentNavigationFooter({
  instructions = '↑/↓ navigate · Enter select · Esc back',
}: AgentNavigationFooterProps): React.ReactNode {
  return (
    <Box marginTop={1}>
      <ThemedText dimColor>{instructions}</ThemedText>
    </Box>
  )
}
