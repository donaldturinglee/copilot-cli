import React from 'react'
import { Box } from '../ink/components/box.js'
import { useInput } from '../ink/hooks/use_input.js'
import { Dialog } from './design_system/dialog.js'
import { ThemedText } from './design_system/themed_text.js'

export type TeleportStashProps = {
  dirtyFileCount: number
  onStashAndContinue: () => void
  onCancel: () => void
}

export function TeleportStash({
  dirtyFileCount,
  onStashAndContinue,
  onCancel,
}: TeleportStashProps): React.ReactNode {
  useInput((input, key, event) => {
    if (
      key.return ||
      input === 's' ||
      input === 'S' ||
      input === 'y' ||
      input === 'Y'
    ) {
      onStashAndContinue()
      event.stopImmediatePropagation()
    }
  })

  return (
    <Dialog
      title={`Uncommitted Local Changes (${dirtyFileCount} file${dirtyFileCount === 1 ? '' : 's'})`}
      color="warning"
      overlayId="teleport-stash-dialog"
      onCancel={onCancel}
    >
      <Box flexDirection="column" gap={1}>
        <ThemedText>
          Stash local modifications before checking out the teleported branch?
        </ThemedText>
        <ThemedText dimColor>
          Enter or s to stash &amp; continue · Esc or n to cancel
        </ThemedText>
      </Box>
    </Dialog>
  )
}
