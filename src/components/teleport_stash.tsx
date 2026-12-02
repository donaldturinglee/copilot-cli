import React from 'react'
import { Box } from '../ink/components/box.js'
import { Text } from '../ink/components/text.js'
import { useInput } from '../ink/hooks/use_input.js'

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
  useInput((input, key) => {
    if (key.escape || input === 'n') {
      onCancel()
      return
    }
    if (key.return || input === 's' || input === 'y') {
      onStashAndContinue()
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
        Uncommitted Local Changes ({dirtyFileCount} file
        {dirtyFileCount === 1 ? '' : 's'})
      </Text>
      <Text>
        Stash local modifications before checking out the teleported branch?
      </Text>
      <Box marginTop={1}>
        <Text dimColor>[Enter/s] Stash & Continue · [Esc/n] Cancel</Text>
      </Box>
    </Box>
  )
}
