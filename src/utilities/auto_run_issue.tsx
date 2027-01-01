import React from 'react'
import { Pane } from '../components/design_system/pane.js'
import { ThemedText } from '../components/design_system/themed_text.js'
import { Box } from '../ink/components/box.js'

export type AutoRunIssueBannerProps = {
  title: string
  detail: string
}

export function AutoRunIssueBanner({
  title,
  detail,
}: AutoRunIssueBannerProps): React.ReactNode {
  return (
    <Pane color="warning">
      <Box flexDirection="column">
        <ThemedText bold color="warning">
          {title}
        </ThemedText>
        <ThemedText dimColor>{detail}</ThemedText>
      </Box>
    </Pane>
  )
}
