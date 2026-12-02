import React, { useState } from 'react'
import { Box } from '../ink/components/box.js'
import { Text } from '../ink/components/text.js'
import { useInput } from '../ink/hooks/use_input.js'
import type { EnvironmentResource as RemoteEnvironment } from '../utilities/teleport/types.js'

export type { RemoteEnvironment }

export type RemoteEnvironmentDialogProps = {
  environments: readonly RemoteEnvironment[]
  selectedEnvironmentId?: string
  onSelect: (env: RemoteEnvironment) => void
  onCancel: () => void
}

export function RemoteEnvironmentDialog({
  environments,
  selectedEnvironmentId,
  onSelect,
  onCancel,
}: RemoteEnvironmentDialogProps): React.ReactNode {
  const initialIndex = Math.max(
    0,
    environments.findIndex(e => e.environment_id === selectedEnvironmentId),
  )
  const [cursor, setCursor] = useState(initialIndex)

  useInput((_, key) => {
    if (key.escape) {
      onCancel()
      return
    }
    if (key.upArrow && environments.length > 0) {
      setCursor(i => (i - 1 + environments.length) % environments.length)
      return
    }
    if (key.downArrow && environments.length > 0) {
      setCursor(i => (i + 1) % environments.length)
      return
    }
    if (key.return && environments[cursor]) {
      onSelect(environments[cursor]!)
    }
  })

  return (
    <Box flexDirection="column" borderStyle="round" paddingX={1}>
      <Text bold color="cyan">
        Select Remote Environment
      </Text>
      {environments.length === 0 ? (
        <Text dimColor>No remote environments configured.</Text>
      ) : (
        environments.map((env, idx) => {
          const active = idx === cursor
          return (
            <Box key={env.environment_id} flexDirection="row" gap={1}>
              <Text color={active ? 'cyan' : undefined}>
                {active ? '❯' : ' '} {env.name}
              </Text>
              <Text dimColor>
                ({env.kind ?? 'cloud'} · {env.environment_id})
              </Text>
            </Box>
          )
        })
      )}
      <Box marginTop={1}>
        <Text dimColor>[↑/↓] Navigate · [Enter] Select · [Esc] Cancel</Text>
      </Box>
    </Box>
  )
}
