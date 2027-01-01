import React from 'react'
import { Box } from '../../ink/components/box.js'
import { NoSelect } from '../../ink/components/no_select.js'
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
        <NoSelect fromLeftEdge>
          <ThemedText dimColor>
            {String(lineNumber).padStart(3, ' ')} │{' '}
          </ThemedText>
        </NoSelect>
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
