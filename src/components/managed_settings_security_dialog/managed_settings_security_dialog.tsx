import React, { useState } from 'react'
import { Box } from '../../ink/components/box.js'
import { Text } from '../../ink/components/text.js'
import { useInput } from '../../ink/hooks/use_input.js'
import type { SettingsJson } from '../../utilities/settings/types.js'
import {
  extractDangerousSettings,
  formatDangerousSettingsList,
} from './utils.js'

export type ManagedSettingsSecurityDialogProps = {
  settings: SettingsJson
  onAccept: () => void
  onReject: () => void
}

export function ManagedSettingsSecurityDialog({
  settings,
  onAccept,
  onReject,
}: ManagedSettingsSecurityDialogProps): React.ReactNode {
  const [selected, setSelected] = useState<'accept' | 'reject'>('accept')
  const dangerous = extractDangerousSettings(settings)
  const items = formatDangerousSettingsList(dangerous)

  useInput((input, key) => {
    if (key.escape || input === 'n') {
      onReject()
      return
    }
    if (input === 'y') {
      onAccept()
      return
    }
    if (key.upArrow || key.downArrow || key.tab) {
      setSelected(prev => (prev === 'accept' ? 'reject' : 'accept'))
      return
    }
    if (key.return) {
      if (selected === 'accept') onAccept()
      else onReject()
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
        Organization Managed Settings Approval Required
      </Text>
      <Text>
        Your organization administrator pushed remote managed settings that can
        execute shell commands or modify environment variables:
      </Text>
      <Box flexDirection="column" marginY={1}>
        {items.map(item => (
          <Text key={item} color="cyan">
            • {item}
          </Text>
        ))}
      </Box>
      <Box flexDirection="column">
        <Text color={selected === 'accept' ? 'green' : undefined}>
          {selected === 'accept' ? '❯ ' : '  '}Accept and continue
        </Text>
        <Text color={selected === 'reject' ? 'red' : undefined}>
          {selected === 'reject' ? '❯ ' : '  '}Reject and exit
        </Text>
      </Box>
    </Box>
  )
}
