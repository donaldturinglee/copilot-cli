import React from 'react'
import { Box } from '../ink/components/box.js'
import { useInput } from '../ink/hooks/use_input.js'
import { Dialog } from './design_system/dialog.js'
import { ThemedText } from './design_system/themed_text.js'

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
  useInput((_, key, event) => {
    if (key.return) {
      onConfirm?.()
      event.stopImmediatePropagation()
    }
  })

  return (
    <Dialog
      title="Continue in Copilot Desktop (/desktop)"
      subtitle="Hand off this CLI session to the Desktop app"
      overlayId="desktop-handoff"
      onCancel={onCancel}
    >
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="column">
          <ThemedText>
            <ThemedText bold>Session: </ThemedText>
            {sessionId}
          </ThemedText>
          <ThemedText dimColor>Workspace: {cwd}</ThemedText>
          <ThemedText color="suggestion">{deepLinkUrl}</ThemedText>
        </Box>
      </Box>
    </Dialog>
  )
}
