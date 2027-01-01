import { statSync } from 'fs'
import { dirname } from 'path'
import React, { useMemo, useState } from 'react'
import { Box } from '../../ink/components/box.js'
import { expandPath } from '../../utilities/path.js'
import { Select } from '../custom_select/select.js'
import { ThemedText } from '../design_system/themed_text.js'
import { PermissionDialog } from './permission_dialog.js'
import type { PermissionDialogProps } from './types.js'

export function FilesystemPermissionDialog({
  request,
  width = 76,
  onResolve,
}: PermissionDialogProps): React.ReactNode {
  const [feedback, setFeedback] = useState('')
  const rawTarget =
    typeof request.input.file_path === 'string' && request.input.file_path.trim()
      ? request.input.file_path.trim()
      : typeof request.input.path === 'string' && request.input.path.trim()
        ? request.input.path.trim()
        : null
  const targetPath = rawTarget ?? '(external path)'

  const resolvedDir = useMemo(() => {
    if (!rawTarget) return null
    try {
      const expanded = expandPath(rawTarget)
      const st = statSync(expanded)
      if (st.isDirectory()) return rawTarget.replace(/[\\/]+$/, '') || rawTarget
    } catch {
      if (rawTarget.endsWith('/') || rawTarget.endsWith('\\')) {
        return rawTarget.replace(/[\\/]+$/, '') || rawTarget
      }
    }
    const parent = dirname(rawTarget)
    return parent && parent !== '.' ? parent : null
  }, [rawTarget])

  return (
    <PermissionDialog
      title={`Filesystem access (${request.toolName})`}
      subtitle={request.askDecision?.message}
      color="permission"
      width={width}
      overlayId={`perm-${request.id}`}
      onCancel={() =>
        onResolve({
          behavior: 'deny',
          message: `User denied filesystem access to ${targetPath}.`,
        })
      }
    >
      <Box flexDirection="column" gap={1}>
        <ThemedText>Path: {targetPath}</ThemedText>
        <ThemedText>Do you want to proceed?</ThemedText>
        <Select
          options={[
            { label: 'Yes, allow once', value: 'once' },
            ...(resolvedDir
              ? [
                  {
                    label: `Yes, allow directory ${resolvedDir} for this session`,
                    value: 'add_dir',
                  },
                ]
              : []),
            { label: 'No, deny access', value: 'deny' },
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
                    ? `User denied filesystem access to ${targetPath}: ${clean}`
                    : `User denied filesystem access to ${targetPath}.`,
                })
              },
            },
          ]}
          onChange={choice => {
            if (choice === 'once') onResolve({ behavior: 'allow' })
            else if (choice === 'add_dir' && resolvedDir) {
              onResolve({
                behavior: 'allow',
                updatedPermissions: [
                  {
                    type: 'addDirectories',
                    directories: [resolvedDir],
                    destination: 'session',
                  },
                ],
              })
            } else {
              onResolve({
                behavior: 'deny',
                message: `User denied filesystem access to ${targetPath}.`,
              })
            }
          }}
        />
      </Box>
    </PermissionDialog>
  )
}
