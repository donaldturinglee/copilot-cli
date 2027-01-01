import { existsSync, readFileSync, statSync } from 'fs'
import { basename, relative } from 'path'
import React, { useCallback, useMemo, useState } from 'react'
import { Box } from '../../ink/components/box.js'
import { Text } from '../../ink/components/text.js'
import { getCwd } from '../../utilities/cwd.js'
import { expandPath } from '../../utilities/path.js'
import { Select } from '../custom_select/select.js'
import { ThemedBox } from '../design_system/themed_box.js'
import { ThemedText } from '../design_system/themed_text.js'
import { FileEditToolDiff } from '../file_edit_tool_diff.js'
import { HighlightedCode } from '../highlighted_code.js'
import { PermissionDialog } from './permission_dialog.js'
import { buildAlwaysAllowUpdate } from './permission_persistence.js'
import type { PermissionDialogProps } from './types.js'

const MAX_OVERWRITE_DIFF_BYTES = 128 * 1024

export function FileWritePermissionDialog({
  request,
  width = 76,
  onResolve,
}: PermissionDialogProps): React.ReactNode {
  const [feedback, setFeedback] = useState('')
  const filePath =
    typeof request.input.file_path === 'string'
      ? request.input.file_path
      : '(unknown file)'
  const content =
    typeof request.input.content === 'string' ? request.input.content : ''
  const allLines = content.split('\n')
  const previewLines = allLines.slice(0, 10)
  const relPath =
    filePath !== '(unknown file)' ? relative(getCwd(), filePath) || filePath : filePath

  const existingInfo = useMemo(() => {
    if (filePath === '(unknown file)') {
      return { exists: false, existingContent: null as string | null }
    }
    try {
      const resolved = expandPath(filePath)
      if (!existsSync(resolved)) {
        return { exists: false, existingContent: null }
      }
      const st = statSync(resolved)
      if (!st.isFile() || st.size > MAX_OVERWRITE_DIFF_BYTES) {
        return { exists: st.isFile(), existingContent: null }
      }
      return {
        exists: true,
        existingContent: readFileSync(resolved, 'utf8'),
      }
    } catch {
      return { exists: false, existingContent: null }
    }
  }, [filePath])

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

  const isOverwrite = existingInfo.exists

  return (
    <PermissionDialog
      title={`${isOverwrite ? 'Update' : 'Create'} file: ${relPath}`}
      subtitle={request.askDecision?.message}
      color="permission"
      width={width}
      overlayId={`perm-${request.id}`}
      onCycleMode={allowSessionEdits}
      onCancel={() =>
        onResolve({
          behavior: 'deny',
          message: `User rejected write to ${filePath}.`,
        })
      }
    >
      <Box flexDirection="column" gap={1}>
        {isOverwrite && existingInfo.existingContent !== null ? (
          existingInfo.existingContent === content ? (
            <ThemedText dimColor>
              (File already exists with identical content)
            </ThemedText>
          ) : (
            <FileEditToolDiff
              filePath={filePath}
              oldString={existingInfo.existingContent}
              newString={content}
              width={Math.max(30, width - 4)}
            />
          )
        ) : (
          <ThemedBox
            borderStyle="dashed"
            borderColor="subtle"
            borderLeft={false}
            borderRight={false}
            paddingX={1}
            flexDirection="column"
          >
            <HighlightedCode
              code={previewLines.join('\n')}
              filePath={filePath !== '(unknown file)' ? filePath : undefined}
              width={Math.max(24, width - 6)}
            />
            {allLines.length > 10 ? (
              <ThemedText dimColor>
                … +{allLines.length - 10} lines
              </ThemedText>
            ) : null}
          </ThemedBox>
        )}
        <Text>
          <ThemedText>
            Do you want to {isOverwrite ? 'overwrite' : 'create'}{' '}
          </ThemedText>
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
              label: 'Yes, always allow Write tool',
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
                    ? `User rejected write to ${filePath}: ${clean}`
                    : `User rejected write to ${filePath}.`,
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
                  'Write',
                  request.input,
                  'localSettings',
                  request.askDecision?.suggestions,
                ),
                persistToDisk: true,
              })
            } else {
              onResolve({
                behavior: 'deny',
                message: `User rejected write to ${filePath}.`,
              })
            }
          }}
        />
      </Box>
    </PermissionDialog>
  )
}
