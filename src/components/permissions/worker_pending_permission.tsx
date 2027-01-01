import React from 'react'
import { Box } from '../../ink/components/box.js'
import { useInput } from '../../ink/hooks/use_input.js'
import { Select } from '../custom_select/select.js'
import type { ThemeColorKey } from '../design_system/color.js'
import { KeyboardShortcutHint } from '../design_system/keyboard_shortcut_hint.js'
import { ThemedText } from '../design_system/themed_text.js'
import { PermissionDialog } from './permission_dialog.js'

const WORKER_COLOR_MAP: Record<string, ThemeColorKey> = {
  red: 'red_FOR_SUBAGENTS_ONLY',
  blue: 'blue_FOR_SUBAGENTS_ONLY',
  green: 'green_FOR_SUBAGENTS_ONLY',
  yellow: 'yellow_FOR_SUBAGENTS_ONLY',
  purple: 'purple_FOR_SUBAGENTS_ONLY',
  orange: 'orange_FOR_SUBAGENTS_ONLY',
  pink: 'pink_FOR_SUBAGENTS_ONLY',
  cyan: 'cyan_FOR_SUBAGENTS_ONLY',
}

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
  requestId,
  workerName,
  workerColor = 'cyan',
  toolName,
  host,
  description,
  queueCount,
  isActive = true,
  width,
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

  const resolvedWorkerColor: ThemeColorKey =
    WORKER_COLOR_MAP[workerColor] ?? 'cyan_FOR_SUBAGENTS_ONLY'

  return (
    <PermissionDialog
      title="Worker Permission Request"
      subtitle={
        queueCount && queueCount > 1
          ? `+${queueCount - 1} additional worker request(s) queued`
          : undefined
      }
      width={width}
      overlayId={requestId ? `worker-perm-${requestId}` : 'worker-perm'}
      titleRight={
        <ThemedText bold color={resolvedWorkerColor}>
          [{workerName}]
        </ThemedText>
      }
    >
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="column">
          <Box flexDirection="row" gap={1}>
            <ThemedText dimColor>Requested:</ThemedText>
            <ThemedText bold>{targetSummary}</ThemedText>
          </Box>
          {description ? (
            <ThemedText dimColor>{description}</ThemedText>
          ) : null}
        </Box>

        <Select<'approve' | 'deny'>
          isDisabled={!isActive}
          options={[
            { label: '[y] Approve', value: 'approve' },
            { label: '[n] Deny', value: 'deny' },
          ]}
          onChange={choice => {
            if (choice === 'approve') onApprove()
            else onDeny()
          }}
        />

        <ThemedText dimColor>
          <KeyboardShortcutHint shortcut="Esc" action="to deny" />
        </ThemedText>
      </Box>
    </PermissionDialog>
  )
}
