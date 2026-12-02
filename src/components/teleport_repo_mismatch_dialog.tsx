import React from 'react'
import { Box } from '../ink/components/box.js'
import { Text } from '../ink/components/text.js'
import { useInput } from '../ink/hooks/use_input.js'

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
  useInput((input, key) => {
    if (key.escape || input === 'n') {
      onCancel()
      return
    }
    if ((key.return || input === 'y') && onProceedAnyway) {
      onProceedAnyway()
    }
  })

  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor="yellow"
      paddingX={1}
    >
      <Text bold color="yellow">
        Repository Mismatch
      </Text>
      <Text>Remote session repository: {sessionRepo}</Text>
      <Text>Local repository: {currentRepo ?? '(not in a GitHub repository)'}</Text>
      <Box marginTop={1}>
        <Text dimColor>
          {onProceedAnyway
            ? '[y/Enter] Resume transcript anyway · [n/Esc] Cancel'
            : '[Esc] Cancel and switch to the matching repository'}
        </Text>
      </Box>
    </Box>
  )
}
