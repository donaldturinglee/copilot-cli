import React from 'react'
import { Box } from '../ink/components/box.js'
import { useInput } from '../ink/hooks/use_input.js'
import { Byline } from './design_system/byline.js'
import { Dialog } from './design_system/dialog.js'
import { KeyboardShortcutHint } from './design_system/keyboard_shortcut_hint.js'
import { ThemedText } from './design_system/themed_text.js'

export type TeleportRepoMismatchDialogProps = {
  sessionRepo: string
  currentRepo: string | null
  onProceedAnyway?: () => void
  onCancel: () => void
}

export function TeleportRepoMismatchDialog({
  sessionRepo,
  currentRepo,
  onProceedAnyway,
  onCancel,
}: TeleportRepoMismatchDialogProps): React.ReactNode {
  useInput((input, key, event) => {
    if ((key.return || input === 'y' || input === 'Y') && onProceedAnyway) {
      onProceedAnyway()
      event.stopImmediatePropagation()
    }
  })

  return (
    <Dialog
      title="Repository Mismatch"
      color="warning"
      overlayId="teleport-repo-mismatch"
      dismissOnEnter={!onProceedAnyway}
      onCancel={onCancel}
      footer={
        onProceedAnyway ? (
          <Byline>
            <KeyboardShortcutHint shortcut="y/Enter" action="resume anyway" />
            <KeyboardShortcutHint shortcut="n/Esc" action="to cancel" />
          </Byline>
        ) : undefined
      }
    >
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="column">
          <ThemedText>Remote session repository: {sessionRepo}</ThemedText>
          <ThemedText>
            Local repository: {currentRepo ?? '(not in a GitHub repository)'}
          </ThemedText>
        </Box>
      </Box>
    </Dialog>
  )
}
