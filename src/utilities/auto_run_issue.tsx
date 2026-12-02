import React from 'react'
import { Box } from '../ink/components/box.js'
import { Text } from '../ink/components/text.js'

export type AutoRunIssueBannerProps = {
  title: string
  detail: string
}

export function AutoRunIssueBanner({
  title,
  detail,
}: AutoRunIssueBannerProps): React.ReactNode {
  return (
    <Box flexDirection="column" borderStyle="round" borderColor="yellow" paddingX={1}>
      <Text bold color="yellow">
        {title}
      </Text>
      <Text dimColor>{detail}</Text>
    </Box>
  )
}
