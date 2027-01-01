import React from 'react'
import { Box } from '../../ink/components/box.js'
import { useInput } from '../../ink/hooks/use_input.js'
import type { SettingsJson } from '../../utilities/settings/types.js'
import { Select } from '../custom_select/select.js'
import { Dialog } from '../design_system/dialog.js'
import { ThemedText } from '../design_system/themed_text.js'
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
  const dangerous = extractDangerousSettings(settings)
  const items = formatDangerousSettingsList(dangerous)

  useInput((input, _key, event) => {
    if (input === 'y' || input === 'Y') {
      onAccept()
      event.stopImmediatePropagation()
    }
  })

  return (
    <Dialog
      title="Organization Managed Settings Approval Required"
      color="warning"
      overlayId="managed-settings-security-dialog"
      onCancel={onReject}
    >
      <Box flexDirection="column" gap={1}>
        <ThemedText>
          Your organization administrator pushed remote managed settings that
          can execute shell commands or modify environment variables:
        </ThemedText>
        {items.length > 0 ? (
          <Box flexDirection="column">
            {items.map(item => (
              <ThemedText key={item} color="suggestion">
                • {item}
              </ThemedText>
            ))}
          </Box>
        ) : null}
        <Select<'accept' | 'reject'>
          options={[
            { label: 'Accept and continue', value: 'accept' },
            { label: 'Reject and exit', value: 'reject' },
          ]}
          onChange={choice => {
            if (choice === 'accept') onAccept()
            else onReject()
          }}
          onCancel={onReject}
        />
      </Box>
    </Dialog>
  )
}
