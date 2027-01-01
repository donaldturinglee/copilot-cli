import React, { useState } from 'react'
import { Box } from '../../ink/components/box.js'
import { getDestructiveCommandWarning } from '../../tools/bash_tool/destructive_command_warning.js'
import { permissionRuleValueToString } from '../../utilities/permissions/permission_rule_parser.js'
import { Select } from '../custom_select/select.js'
import { ThemedBox } from '../design_system/themed_box.js'
import { ThemedText } from '../design_system/themed_text.js'
import { PermissionDialog } from './permission_dialog.js'
import {
  buildAlwaysAllowRuleForTool,
  buildAlwaysAllowUpdate,
} from './permission_persistence.js'
import type { PermissionDialogProps } from './types.js'

export function BashPermissionDialog({
  request,
  width = 76,
  onResolve,
}: PermissionDialogProps): React.ReactNode {
  const [feedback, setFeedback] = useState('')
  const command =
    typeof request.input.command === 'string' ? request.input.command : ''
  const description =
    typeof request.input.description === 'string'
      ? request.input.description
      : undefined
  const destructiveWarning = getDestructiveCommandWarning(command)
  const ruleLabel = permissionRuleValueToString(
    buildAlwaysAllowRuleForTool('Bash', request.input),
  )

  return (
    <PermissionDialog
      title="Bash command"
      subtitle={description ?? request.askDecision?.message}
      color={destructiveWarning ? 'warning' : 'permission'}
      width={width}
      overlayId={`perm-${request.id}`}
      onCancel={() =>
        onResolve({ behavior: 'deny', message: 'User rejected Bash command.' })
      }
    >
      <Box flexDirection="column" gap={1}>
        <ThemedBox paddingX={1} flexDirection="column">
          <ThemedText>{command || '(empty command)'}</ThemedText>
        </ThemedBox>
        {destructiveWarning ? (
          <ThemedText color="warning" bold>
            ⚠ Warning: {destructiveWarning}
          </ThemedText>
        ) : null}
        <ThemedText>Do you want to proceed?</ThemedText>
        <Select
          options={[
            { label: 'Yes', value: 'once' },
            {
              label: `Yes, always allow ${ruleLabel}`,
              value: 'always_local',
              description: 'Save to .copilot/settings.local.json',
            },
            {
              label: 'Yes, allow for this session',
              value: 'session',
            },
            { label: 'No', value: 'deny' },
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
                    ? `User rejected Bash command: ${clean}`
                    : 'User rejected Bash command.',
                })
              },
            },
          ]}
          onChange={choice => {
            if (choice === 'once') {
              onResolve({ behavior: 'allow' })
            } else if (choice === 'always_local') {
              onResolve({
                behavior: 'allow',
                updatedPermissions: buildAlwaysAllowUpdate(
                  'Bash',
                  request.input,
                  'localSettings',
                  request.askDecision?.suggestions,
                ),
                persistToDisk: true,
              })
            } else if (choice === 'session') {
              onResolve({
                behavior: 'allow',
                updatedPermissions: buildAlwaysAllowUpdate(
                  'Bash',
                  request.input,
                  'session',
                  request.askDecision?.suggestions,
                ),
              })
            } else {
              onResolve({
                behavior: 'deny',
                message: 'User rejected Bash command.',
              })
            }
          }}
        />
      </Box>
    </PermissionDialog>
  )
}
