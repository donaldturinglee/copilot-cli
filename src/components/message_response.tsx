import React, { createContext, useContext } from 'react'
import { Box } from '../ink/components/box.js'
import { NoSelect } from '../ink/components/no_select.js'
import { ThemedText } from './design_system/themed_text.js'

export type MessageResponseProps = {
  height?: number
  children: React.ReactNode
}

const MessageResponseContext = createContext(false)

/**
 * 1:1 `v1` tool/assistant response wrapper prefixed with a non-selectable
 * `  ⎿  ` tree connector, suppressing nested `⎿` prefixes automatically.
 */
export function MessageResponse({
  height,
  children,
}: MessageResponseProps): React.ReactNode {
  const isInsideResponse = useContext(MessageResponseContext)
  if (isInsideResponse) {
    return <>{children}</>
  }

  return (
    <MessageResponseContext.Provider value={true}>
      <Box flexDirection="row" height={height} overflowY="hidden">
        <NoSelect fromLeftEdge={true} flexShrink={0}>
          <ThemedText dimColor>{'  ⎿  '}</ThemedText>
        </NoSelect>
        <Box flexDirection="column" flexShrink={1} flexGrow={1}>
          {children}
        </Box>
      </Box>
    </MessageResponseContext.Provider>
  )
}
