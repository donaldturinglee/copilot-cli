import React from 'react'
import { Box } from '../ink/components/box.js'
import type { EnvironmentResource as RemoteEnvironment } from '../utilities/teleport/types.js'
import { Select } from './custom_select/select.js'
import { Dialog } from './design_system/dialog.js'
import { ThemedText } from './design_system/themed_text.js'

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
  return (
    <Dialog
      title="Select Remote Environment (/remote-env)"
      subtitle="Choose a cloud execution environment"
      overlayId="remote-env-dialog"
      dismissOnEnter={environments.length === 0}
      onCancel={onCancel}
    >
      <Box flexDirection="column" gap={1}>
        {environments.length === 0 ? (
          <ThemedText dimColor>
            No remote cloud environments configured for this workspace.
          </ThemedText>
        ) : (
          <Select
            defaultValue={
              selectedEnvironmentId ?? environments[0]?.environment_id
            }
            options={environments.map(env => ({
              label: env.name,
              value: env.environment_id,
              description: `${env.kind ?? 'cloud'} · ${env.environment_id}`,
            }))}
            onChange={selectedId => {
              const found = environments.find(
                e => e.environment_id === selectedId,
              )
              if (found) onSelect(found)
            }}
            onCancel={onCancel}
          />
        )}
      </Box>
    </Dialog>
  )
}
