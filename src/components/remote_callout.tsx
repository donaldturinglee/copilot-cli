import React from 'react'
import { Box } from '../ink/components/box.js'
import { Text } from '../ink/components/text.js'

export type RemoteCalloutProps = {
  sessionUrl: string
  status?: 'ready' | 'connected' | 'reconnecting' | 'background'
  title?: string
}

export function RemoteCallout({
  sessionUrl,
  status = 'connected',
  title,
}: RemoteCalloutProps): React.ReactNode {
  const badgeColor =
    status === 'reconnecting'
      ? 'yellow'
      : status === 'background'
        ? 'magenta'
        : 'green'
  const label =
    status === 'reconnecting'
      ? 'Remote reconnecting'
      : status === 'background'
        ? 'Cloud session running'
        : 'Remote Control active'

  return (
    <Box flexDirection="row" gap={1}>
      <Text color={badgeColor}>● {label}</Text>
      {title ? <Text bold>{title}</Text> : null}
      <Text dimColor>{sessionUrl}</Text>
    </Box>
  )
}
