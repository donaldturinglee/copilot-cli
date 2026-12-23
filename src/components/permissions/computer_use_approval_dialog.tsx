import React from 'react'
import { Box } from '../../ink/components/box.js'
import type { ColorValue } from '../../ink/styles.js'
import {
  COMPUTER_USE_ABORT_HINT,
  type ComputerUseRiskLevel,
  describeComputerUseAction,
  parseComputerUseActionInput,
} from '../../utilities/computer_use/index.js'
import { Select } from '../custom_select/select.js'
import { Dialog } from '../design_system/dialog.js'
import { ThemedBox } from '../design_system/themed_box.js'
import { ThemedText } from '../design_system/themed_text.js'
import { buildAlwaysAllowUpdate } from './permission_persistence.js'
import type { PermissionDialogProps } from './types.js'

function getRiskBadgeColor(risk: ComputerUseRiskLevel): ColorValue {
  if (risk === 'high') return 'red'
  if (risk === 'medium') return 'yellow'
  return 'green'
}

export function ComputerUseApprovalDialog({
  request,
  width = 76,
  onResolve,
}: PermissionDialogProps): React.ReactNode {
  const parsedAction = parseComputerUseActionInput(request.input)
  const summary = parsedAction
    ? describeComputerUseAction(parsedAction)
    : {
        label:
          typeof request.input['action'] === 'string'
            ? request.input['action']
            : request.toolName,
        targetSummary: JSON.stringify(request.input).slice(0, 120),
        risk: 'high' as const,
      }

  const badgeColor = getRiskBadgeColor(summary.risk)

  return (
    <Dialog
      title="Computer Use GUI action approval"
      subtitle={request.askDecision?.message ?? COMPUTER_USE_ABORT_HINT}
      borderColor="permission"
      width={width}
      overlayId={`perm-${request.id}`}
      onCancel={() =>
        onResolve({
          behavior: 'deny',
          message: 'User denied Computer Use action.',
        })
      }
    >
      <Box flexDirection="column" gap={1}>
        <ThemedBox
          borderStyle="single"
          borderColor={badgeColor}
          paddingX={1}
          flexDirection="column"
        >
          <Box flexDirection="row" justifyContent="space-between" gap={2}>
            <ThemedText bold>Action: {summary.label}</ThemedText>
            <ThemedText bold color={badgeColor}>
              [{summary.risk.toUpperCase()} RISK]
            </ThemedText>
          </Box>
          <ThemedText>Target: {summary.targetSummary}</ThemedText>
          <ThemedText dimColor>{COMPUTER_USE_ABORT_HINT}</ThemedText>
        </ThemedBox>

        <Select
          options={[
            {
              label: 'Allow',
              value: 'allow_once',
              description: `Execute ${summary.label} once`,
            },
            {
              label: 'Allow for Session',
              value: 'allow_session',
              description: 'Allow Computer Use actions during this session',
            },
            {
              label: 'Deny',
              value: 'deny',
              description: 'Reject this desktop GUI action',
            },
          ]}
          onChange={choice => {
            if (choice === 'allow_once') {
              onResolve({ behavior: 'allow' })
            } else if (choice === 'allow_session') {
              onResolve({
                behavior: 'allow',
                updatedPermissions: buildAlwaysAllowUpdate(
                  request.toolName,
                  request.input,
                  'session',
                  request.askDecision?.suggestions,
                ),
              })
            } else {
              onResolve({
                behavior: 'deny',
                message: 'User denied Computer Use action.',
              })
            }
          }}
        />
      </Box>
    </Dialog>
  )
}
