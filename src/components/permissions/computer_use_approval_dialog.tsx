import React, { useState } from 'react'
import { Box } from '../../ink/components/box.js'
import {
  COMPUTER_USE_ABORT_HINT,
  type ComputerUseRiskLevel,
  describeComputerUseAction,
  parseComputerUseActionInput,
} from '../../utilities/computer_use/index.js'
import { Select } from '../custom_select/select.js'
import type { ThemeColorKey } from '../design_system/color.js'
import { ThemedBox } from '../design_system/themed_box.js'
import { ThemedText } from '../design_system/themed_text.js'
import { PermissionDialog } from './permission_dialog.js'
import { buildAlwaysAllowUpdate } from './permission_persistence.js'
import type { PermissionDialogProps } from './types.js'

function getRiskBadgeColor(risk: ComputerUseRiskLevel): ThemeColorKey {
  if (risk === 'high') return 'error'
  if (risk === 'medium') return 'warning'
  return 'success'
}

export function ComputerUseApprovalDialog({
  request,
  width,
  onResolve,
}: PermissionDialogProps): React.ReactNode {
  const [feedback, setFeedback] = useState('')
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
    <PermissionDialog
      title="Computer Use GUI action approval"
      subtitle={request.askDecision?.message}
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
          borderTop={true}
          borderBottom={true}
          borderLeft={false}
          borderRight={false}
          borderStyle="dashed"
          borderColor="subtle"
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
            {
              type: 'input',
              label: 'Tell Copilot what to do differently…',
              placeholder: 'Tell Copilot what to do differently…',
              value: 'deny_feedback',
              inputValue: feedback,
              onInputChange: setFeedback,
              onInputSubmit: text => {
                const clean = text.trim()
                onResolve({
                  behavior: 'deny',
                  message: clean
                    ? `User denied Computer Use action: ${clean}`
                    : 'User denied Computer Use action.',
                })
              },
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
    </PermissionDialog>
  )
}
