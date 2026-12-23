import React, { memo } from 'react'
import { Box } from '../../ink/components/box.js'
import { ThemedText } from '../design_system/themed_text.js'

export type AdvisorMessageViewProps = {
  model: string
  advice: string
  question?: string
  width?: number
}

export const AdvisorMessageView = memo(function AdvisorMessageView({
  model,
  advice,
  question,
  width,
}: AdvisorMessageViewProps): React.ReactNode {
  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      paddingX={1}
      marginLeft={2}
      width={width}
    >
      <Box flexDirection="row" gap={1}>
        <ThemedText bold color="suggestion">
          Advisor
        </ThemedText>
        <ThemedText dimColor>({model})</ThemedText>
      </Box>
      {question ? (
        <Box marginTop={0}>
          <ThemedText dimColor>Q: {question}</ThemedText>
        </Box>
      ) : null}
      <Box flexDirection="column" marginTop={0}>
        <ThemedText>{advice}</ThemedText>
      </Box>
    </Box>
  )
})
