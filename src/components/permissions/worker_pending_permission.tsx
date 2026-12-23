import React from 'react'
import { Box } from '../../ink/components/box.js'
import { useInput } from '../../ink/hooks/use_input.js'
import { ThemedBox } from '../design_system/themed_box.js'
import { ThemedText } from '../design_system/themed_text.js'

export type WorkerPendingPermissionProps = {
  requestId?: string
  workerName: string
  workerColor?: string
  toolName?: string
  host?: string
  description?: string
  queueCount?: number
  isActive?: boolean
  width?: number
  onApprove: () => void
  onDeny: () => void
}

export function WorkerPendingPermission({
  workerName,
  workerColor = 'cyan',
  toolName,
  host,
  description,
  queueCount,
  isActive = true,
  width = 74,
  onApprove,
  onDeny,
}: WorkerPendingPermissionProps): React.ReactNode {
  useInput(
    (input, key, event) => {
      if (input === 'y' || input === 'Y') {
        event.stopImmediatePropagation()
        onApprove()
      } else if (input === 'n' || input === 'N' || key.escape) {
        event.stopImmediatePropagation()
        onDeny()
      }
    },
    { isActive },
  )

  const targetSummary =
    toolName && host
      ? `${toolName} (${host})`
      : toolName
        ? toolName
        : host
          ? host
          : 'permission request'

  return (
    <ThemedBox
      flexDirection="column"
      borderStyle="round"
      borderColor="permission"
      paddingX={1}
      width={width}
    >
      <Box flexDirection="row" gap={1}>
        <ThemedText bold color="permission">
          Worker Permission Request
        </ThemedText>
        <ThemedText bold color={workerColor}>
          [{workerName}]
        </ThemedText>
        {queueCount && queueCount > 1 ? (
          <ThemedText dimColor>(+{queueCount - 1} queued)</ThemedText>
        ) : null}
      </Box>

      <Box flexDirection="row" gap={1} marginTop={0}>
        <ThemedText dimColor>Requested:</ThemedText>
        <ThemedText bold>{targetSummary}</ThemedText>
      </Box>

      {description ? (
        <Box marginTop={0}>
          <ThemedText dimColor>{description}</ThemedText>
        </Box>
      ) : null}

      <Box flexDirection="row" gap={2} marginTop={1}>
        <ThemedText color="success" bold>
          [y] Approve
        </ThemedText>
        <ThemedText color="error" bold>
          [n] Deny
        </ThemedText>
      </Box>
    </ThemedBox>
  )
}
