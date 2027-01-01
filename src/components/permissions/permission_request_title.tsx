import React from 'react'
import { Box } from '../../ink/components/box.js'
import type { ThemeColorKey } from '../design_system/color.js'
import { ThemedText } from '../design_system/themed_text.js'

export type PermissionRequestTitleProps = {
  title: string
  subtitle?: React.ReactNode
  color?: ThemeColorKey
  workerName?: string
}

export function PermissionRequestTitle({
  title,
  subtitle,
  color = 'permission',
  workerName,
}: PermissionRequestTitleProps): React.ReactNode {
  return (
    <Box flexDirection="column">
      <Box flexDirection="row" gap={1}>
        <ThemedText bold color={color}>
          {title}
        </ThemedText>
        {workerName ? (
          <ThemedText dimColor>· @{workerName}</ThemedText>
        ) : null}
      </Box>
      {subtitle != null ? (
        typeof subtitle === 'string' ? (
          <ThemedText dimColor wrap="truncate-start">
            {subtitle}
          </ThemedText>
        ) : (
          subtitle
        )
      ) : null}
    </Box>
  )
}
