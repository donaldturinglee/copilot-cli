/**
 * Interactive permission approval dialog for `SkillTool` (`Skill(name)` /
 * `Skill(name:*)`).
 */

import React, { useState } from 'react'
import { SKILL_TOOL_NAME } from '../../constants/tools.js'
import { Box } from '../../ink/components/box.js'
import type { SelectOptionItem } from '../custom_select/option_map.js'
import { Select } from '../custom_select/select.js'
import { ThemedText } from '../design_system/themed_text.js'
import { PermissionDialog } from './permission_dialog.js'
import type { PermissionDialogProps } from './types.js'

/**
 * Renders the interactive approval prompt before executing a privileged skill.
 */
export function SkillPermissionDialog({
  request,
  width,
  onResolve,
}: PermissionDialogProps): React.ReactNode {
  const [feedback, setFeedback] = useState('')
  const rawSkill =
    typeof request.input.skill === 'string'
      ? request.input.skill.trim().replace(/^\/+/, '')
      : 'unknown'
  const rawArgs =
    typeof request.input.args === 'string' ? request.input.args.trim() : ''
  const description = request.askDecision?.metadata?.command?.description

  const options: SelectOptionItem[] = [
    { label: 'Yes', value: 'yes' },
    {
      label: `Yes, and don't ask again for Skill(${rawSkill})`,
      value: 'yes-exact',
    },
    ...(rawArgs
      ? [
          {
            label: `Yes, and don't ask again for Skill(${rawSkill}:*)`,
            value: 'yes-prefix',
          },
        ]
      : []),
    { label: 'No', value: 'no' },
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
            ? `User rejected skill execution: ${clean}`
            : 'User rejected skill execution',
        })
      },
    },
  ]

  return (
    <PermissionDialog
      title={`Use skill "${rawSkill}"?`}
      subtitle="Copilot may use instructions, code, or files from this Skill."
      color="permission"
      width={width}
      overlayId={`perm-${request.id}`}
      onCancel={() =>
        onResolve({
          behavior: 'deny',
          message: 'User rejected skill execution',
        })
      }
    >
      <Box flexDirection="column" gap={1}>
        {description ? <ThemedText dimColor>{description}</ThemedText> : null}
        {rawArgs ? <ThemedText>Arguments: {rawArgs}</ThemedText> : null}
        <ThemedText>Do you want to proceed?</ThemedText>
        <Select
          options={options}
          onChange={choice => {
            if (choice === 'yes') {
              onResolve({ behavior: 'allow' })
            } else if (choice === 'yes-exact') {
              onResolve({
                behavior: 'allow',
                persistToDisk: true,
                updatedPermissions: [
                  {
                    type: 'addRules',
                    destination: 'localSettings',
                    behavior: 'allow',
                    rules: [
                      { toolName: SKILL_TOOL_NAME, ruleContent: rawSkill },
                    ],
                  },
                ],
              })
            } else if (choice === 'yes-prefix') {
              onResolve({
                behavior: 'allow',
                persistToDisk: true,
                updatedPermissions: [
                  {
                    type: 'addRules',
                    destination: 'localSettings',
                    behavior: 'allow',
                    rules: [
                      {
                        toolName: SKILL_TOOL_NAME,
                        ruleContent: `${rawSkill}:*`,
                      },
                    ],
                  },
                ],
              })
            } else {
              onResolve({
                behavior: 'deny',
                message: 'User rejected skill execution',
              })
            }
          }}
          onCancel={() =>
            onResolve({
              behavior: 'deny',
              message: 'User rejected skill execution',
            })
          }
        />
      </Box>
    </PermissionDialog>
  )
}
