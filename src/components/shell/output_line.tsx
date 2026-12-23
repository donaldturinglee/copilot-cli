import React from 'react'
import { Box } from '../../ink/components/box.js'
import { ThemedText } from '../design_system/themed_text.js'

export type OutputLineProps = {
  line: string
  isStderr?: boolean
  lineNumber?: number
}

export function OutputLine({
  line,
  isStderr = false,
  lineNumber,
}: OutputLineProps): React.ReactNode {
  return (
    <Box flexDirection="row">
      {lineNumber !== undefined ? (
        <ThemedText dimColor>
          {String(lineNumber).padStart(3, ' ')} │{' '}
        </ThemedText>
      ) : null}
      <ThemedText
        color={isStderr ? 'error' : 'text'}
        dimColor={!isStderr}
        wrap="truncate-end"
      >
        {line}
      </ThemedText>
    </Box>
  )
}
