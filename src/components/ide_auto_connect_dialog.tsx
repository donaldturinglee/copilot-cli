import React from 'react'
import { Box } from '../ink/components/box.js'
import { Select } from './custom_select/select.js'
import { Dialog } from './design_system/dialog.js'
import { Pane } from './design_system/pane.js'
import { ThemedText } from './design_system/themed_text.js'

export type IdeAutoConnectDialogProps = {
  ideName: string
  onConfirm?: (autoConnect: boolean) => void
  onCancel?: () => void
}

export function IdeAutoConnectDialog({
  ideName,
  onConfirm,
  onCancel,
}: IdeAutoConnectDialogProps): React.ReactNode {
  if (onConfirm || onCancel) {
    return (
      <Dialog
        title={`Connect to ${ideName}?`}
        color="ide"
        overlayId="ide-auto-connect-dialog"
        onCancel={() => (onCancel ? onCancel() : onConfirm?.(false))}
      >
        <Box flexDirection="column" gap={1}>
          <ThemedText dimColor>
            Enable automatic IDE connection for selection &amp; diff sync.
          </ThemedText>
          <Select<'yes' | 'no'>
            options={[
              { label: `Yes, connect to ${ideName}`, value: 'yes' },
              { label: 'No, skip for now', value: 'no' },
            ]}
            onChange={choice => onConfirm?.(choice === 'yes')}
            onCancel={() => (onCancel ? onCancel() : onConfirm?.(false))}
          />
        </Box>
      </Dialog>
    )
  }

  return (
    <Pane color="ide">
      <Box flexDirection="column">
        <ThemedText bold color="ide">
          Connect to {ideName}?
        </ThemedText>
        <ThemedText dimColor>
          Enable automatic IDE connection for selection &amp; diff sync.
        </ThemedText>
      </Box>
    </Pane>
  )
}
