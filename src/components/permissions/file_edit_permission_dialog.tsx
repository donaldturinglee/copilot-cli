import { basename, relative } from 'path'
import React, { useCallback, useState } from 'react'
import { Box } from '../../ink/components/box.js'
import { Text } from '../../ink/components/text.js'
import { getCwd } from '../../utilities/cwd.js'
import { Select } from '../custom_select/select.js'
import { ThemedText } from '../design_system/themed_text.js'
import { FileEditToolDiff } from '../file_edit_tool_diff.js'
import { PermissionDialog } from './permission_dialog.js'
import { buildAlwaysAllowUpdate } from './permission_persistence.js'
import type { PermissionDialogProps } from './types.js'

export function FileEditPermissionDialog({
  request,
  width = 76,
  onResolve,
}: PermissionDialogProps): React.ReactNode {
  const [feedback, setFeedback] = useState('')
  const filePath =
    typeof request.input.file_path === 'string'
      ? request.input.file_path
      : '(unknown file)'
  const oldString =
    typeof request.input.old_string === 'string' ? request.input.old_string : ''
  const newString =
    typeof request.input.new_string === 'string' ? request.input.new_string : ''

  const relPath =
    filePath !== '(unknown file)' ? relative(getCwd(), filePath) || filePath : filePath

  const allowSessionEdits = useCallback(() => {
    onResolve({
      behavior: 'allow',
      updatedPermissions: [
        {
          type: 'setMode',
          mode: 'acceptEdits',
          destination: 'session',
        },
      ],
    })
  }, [onResolve])

  return (
    <PermissionDialog
      title={`Edit file: ${relPath}`}
      subtitle={request.askDecision?.message}
      color="permission"
      width={width}
      overlayId={`perm-${request.id}`}
      onCycleMode={allowSessionEdits}
      onCancel={() =>
        onResolve({
          behavior: 'deny',
          message: `User rejected edit to ${filePath}.`,
        })
      }
    >
      <Box flexDirection="column" gap={1}>
        {oldString || newString ? (
          <FileEditToolDiff
            filePath={filePath}
            oldString={oldString}
            newString={newString}
            width={Math.max(30, width - 4)}
          />
        ) : (
          <ThemedText dimColor>(No diff preview available)</ThemedText>
        )}
        <Text>
          <ThemedText>Do you want to make this edit to </ThemedText>
          <ThemedText bold>{basename(filePath)}</ThemedText>
          <ThemedText>?</ThemedText>
        </Text>
        <Select
          options={[
            { label: 'Yes', value: 'once' },
            {
              label: 'Yes, allow all edits during this session (shift+tab)',
              value: 'session_edits',
            },
            {
              label: 'Yes, always allow Edit tool',
              value: 'always_local',
              description: 'Save to .copilot/settings.local.json',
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
                    ? `User rejected edit to ${filePath}: ${clean}`
                    : `User rejected edit to ${filePath}.`,
                })
              },
            },
          ]}
          onChange={choice => {
            if (choice === 'once') {
              onResolve({ behavior: 'allow' })
            } else if (choice === 'session_edits') {
              allowSessionEdits()
            } else if (choice === 'always_local') {
              onResolve({
                behavior: 'allow',
                updatedPermissions: buildAlwaysAllowUpdate(
                  'Edit',
                  request.input,
                  'localSettings',
                  request.askDecision?.suggestions,
                ),
                persistToDisk: true,
              })
            } else {
              onResolve({
                behavior: 'deny',
                message: `User rejected edit to ${filePath}.`,
              })
            }
          }}
        />
      </Box>
    </PermissionDialog>
  )
}
