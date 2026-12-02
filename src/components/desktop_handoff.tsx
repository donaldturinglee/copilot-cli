import React from 'react'
import { Box } from '../ink/components/box.js'
import { Text } from '../ink/components/text.js'
import { useInput } from '../ink/hooks/use_input.js'

export type DesktopHandoffProps = {
  deepLinkUrl: string
  sessionId: string
  cwd: string
  onConfirm?: () => void
  onCancel: () => void
}

export function DesktopHandoff({
  deepLinkUrl,
  sessionId,
  cwd,
  onConfirm,
  onCancel,
}: DesktopHandoffProps): React.ReactNode {
  useInput((_, key) => {
    if (key.escape) {
      onCancel()
      return
    }
    if (key.return) {
      onConfirm?.()
    }
  })

  return (
    <Box flexDirection="column" borderStyle="round" paddingX={1}>
      <Text bold color="cyan">
        Continue in Desktop App
      </Text>
      <Text>Session: {sessionId}</Text>
      <Text dimColor>Workspace: {cwd}</Text>
      <Text dimColor>Deep link: {deepLinkUrl}</Text>
      <Box marginTop={1}>
        <Text dimColor>[Enter] Launch Desktop · [Esc] Cancel</Text>
      </Box>
    </Box>
  )
}
