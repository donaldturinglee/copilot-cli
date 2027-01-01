import { relative } from 'path'
import React, { useCallback, useState } from 'react'
import { Box } from '../../ink/components/box.js'
import { getCwd } from '../../utilities/cwd.js'
import { Select } from '../custom_select/select.js'
import { ThemedBox } from '../design_system/themed_box.js'
import { ThemedText } from '../design_system/themed_text.js'
import { HighlightedCode } from '../highlighted_code.js'
import { PermissionDialog } from './permission_dialog.js'
import { buildAlwaysAllowUpdate } from './permission_persistence.js'
import type { PermissionDialogProps } from './types.js'

export function NotebookEditPermissionDialog({
  request,
  width = 76,
  onResolve,
}: PermissionDialogProps): React.ReactNode {
  const [feedback, setFeedback] = useState('')
  const notebookPath =
    typeof request.input.notebook_path === 'string'
      ? request.input.notebook_path
      : '(unknown notebook)'
  const relPath =
    notebookPath !== '(unknown notebook)'
      ? relative(getCwd(), notebookPath) || notebookPath
      : notebookPath
  const editMode =
    typeof request.input.edit_mode === 'string'
      ? request.input.edit_mode
      : 'replace'
  const cellType =
    typeof request.input.cell_type === 'string'
      ? request.input.cell_type
      : undefined
  const cellId =
    typeof request.input.cell_id === 'string'
      ? request.input.cell_id
      : typeof request.input.cell_number === 'number'
        ? `#${request.input.cell_number}`
        : undefined
  const newSource =
    typeof request.input.new_source === 'string' ? request.input.new_source : ''
  const sourceLines = newSource ? newSource.split('\n') : []

  const subtitleParts = [`Mode: ${editMode}`]
  if (cellType) subtitleParts.push(`Type: ${cellType}`)
  if (cellId) subtitleParts.push(`Cell: ${cellId}`)

  const allowSessionEdits = useCallback(() => {
    onResolve({
      behavior: 'allow',
      updatedPermissions: [
        { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
      ],
    })
  }, [onResolve])

  return (
    <PermissionDialog
      title={`NotebookEdit: ${relPath}`}
      subtitle={subtitleParts.join(' · ')}
      color="permission"
      width={width}
      overlayId={`perm-${request.id}`}
      onCycleMode={allowSessionEdits}
      onCancel={() =>
        onResolve({
          behavior: 'deny',
          message: `User rejected notebook edit to ${notebookPath}.`,
        })
      }
    >
      <Box flexDirection="column" gap={1}>
        {sourceLines.length > 0 ? (
          <ThemedBox
            borderStyle="dashed"
            borderColor="subtle"
            borderLeft={false}
            borderRight={false}
            paddingX={1}
            flexDirection="column"
          >
            <HighlightedCode
              code={sourceLines.slice(0, 10).join('\n')}
              language={cellType === 'markdown' ? 'md' : 'py'}
              width={Math.max(24, width - 6)}
            />
            {sourceLines.length > 10 ? (
              <ThemedText dimColor>
                … +{sourceLines.length - 10} lines
              </ThemedText>
            ) : null}
          </ThemedBox>
        ) : null}
        <ThemedText dimColor>
          Allow modifying Jupyter notebook cell in {relPath}?
        </ThemedText>
        <Select
          options={[
            { label: 'Yes, allow once', value: 'once' },
            {
              label: 'Yes, allow all edits during this session (shift+tab)',
              value: 'session_edits',
            },
            {
              label: 'Yes, always allow NotebookEdit',
              value: 'always_local',
            },
            { label: 'No, reject', value: 'deny' },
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
                    ? `User rejected notebook edit to ${notebookPath}: ${clean}`
                    : `User rejected notebook edit to ${notebookPath}.`,
                })
              },
            },
          ]}
          onChange={choice => {
            if (choice === 'once') onResolve({ behavior: 'allow' })
            else if (choice === 'session_edits') allowSessionEdits()
            else if (choice === 'always_local') {
              onResolve({
                behavior: 'allow',
                updatedPermissions: buildAlwaysAllowUpdate(
                  'NotebookEdit',
                  request.input,
                  'localSettings',
                  request.askDecision?.suggestions,
                ),
                persistToDisk: true,
              })
            } else {
              onResolve({
                behavior: 'deny',
                message: `User rejected notebook edit to ${notebookPath}.`,
              })
            }
          }}
        />
      </Box>
    </PermissionDialog>
  )
}
