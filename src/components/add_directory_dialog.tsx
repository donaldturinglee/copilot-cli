import { statSync } from 'fs'
import { resolve } from 'path'
import React, { useState } from 'react'
import { Box } from '../ink/components/box.js'
import { getCwd } from '../utilities/cwd.js'
import { Select } from './custom_select/select.js'
import { Dialog } from './design_system/dialog.js'
import { ThemedText } from './design_system/themed_text.js'
import { TextInput } from './text_input.js'

export type AddWorkspaceDirectoryDialogProps = {
  initialPath?: string
  cwd?: string
  onAddDirectory: (resolvedPath: string, rememberInLocalSettings: boolean) => void
  onCancel: (resolvedPath?: string) => void
}

export function validateWorkspaceDirectoryCandidate(
  rawPath: string,
  baseCwd = getCwd(),
): { ok: true; resolvedPath: string } | { ok: false; error: string } {
  const trimmed = rawPath.trim()
  if (!trimmed) {
    return { ok: false, error: 'Directory path cannot be empty.' }
  }
  if (trimmed.includes('\0')) {
    return { ok: false, error: 'Directory path cannot contain null bytes.' }
  }
  const resolvedPath = resolve(baseCwd, trimmed)
  try {
    const st = statSync(resolvedPath)
    if (!st.isDirectory()) {
      return {
        ok: false,
        error: `Path is not a directory: ${resolvedPath}`,
      }
    }
    return { ok: true, resolvedPath }
  } catch {
    return {
      ok: false,
      error: `Directory does not exist: ${resolvedPath}`,
    }
  }
}

/**
 * `v1`-parity `/add-dir` interactive dialog:
 * - Prompts for a path via `<TextInput>` when invoked without arguments
 * - Validates directory existence before confirming
 * - Lets user choose between current session only or saving to `.copilot/settings.local.json`
 */
export function AddWorkspaceDirectoryDialog({
  initialPath = '',
  cwd,
  onAddDirectory,
  onCancel,
}: AddWorkspaceDirectoryDialogProps): React.ReactNode {
  const baseCwd = cwd ?? getCwd()
  const initialValidation = initialPath.trim()
    ? validateWorkspaceDirectoryCandidate(initialPath, baseCwd)
    : null

  const [pathInput, setPathInput] = useState(initialPath)
  const [validatedPath, setValidatedPath] = useState<string | null>(
    initialValidation && initialValidation.ok
      ? initialValidation.resolvedPath
      : null,
  )
  const [error, setError] = useState<string | null>(
    initialValidation && !initialValidation.ok ? initialValidation.error : null,
  )

  const canStepBackToInput = validatedPath !== null && !initialPath.trim()

  return (
    <Dialog
      title="Add Working Directory (/add-dir)"
      subtitle={
        validatedPath
          ? `Grant workspace read/write access to ${validatedPath}`
          : 'Enter a directory path to grant workspace access'
      }
      overlayId="add-dir-dialog"
      isCancelActive={!canStepBackToInput}
      onCancel={() => onCancel(validatedPath ?? undefined)}
    >
      {validatedPath === null ? (
        <Box flexDirection="column" gap={1}>
          <Box flexDirection="row" gap={1}>
            <ThemedText bold color="suggestion">
              ❯ Path:
            </ThemedText>
            <TextInput
              value={pathInput}
              onChange={val => {
                setPathInput(val)
                setError(null)
              }}
              onSubmit={val => {
                const res = validateWorkspaceDirectoryCandidate(val, baseCwd)
                if (!res.ok) {
                  setError(res.error)
                  return
                }
                setValidatedPath(res.resolvedPath)
              }}
              placeholder="e.g. ../shared-packages or /opt/workspace"
              isActive={true}
              viewportWidth={56}
            />
          </Box>
          {error ? <ThemedText color="error">{error}</ThemedText> : null}
        </Box>
      ) : (
        <Box flexDirection="column" gap={1}>
          <ThemedText>
            Allow Copilot CLI tools to access{' '}
            <ThemedText bold>{validatedPath}</ThemedText>?
          </ThemedText>
          <Select<'session' | 'localSettings' | 'cancel'>
            options={[
              {
                label: 'Yes, for this session',
                value: 'session',
                description: 'Temporary access until this CLI session ends',
              },
              {
                label: 'Yes, and remember in local settings',
                value: 'localSettings',
                description: 'Save to .copilot/settings.local.json',
              },
              {
                label: 'No, cancel',
                value: 'cancel',
              },
            ]}
            onChange={choice => {
              if (choice === 'cancel') {
                onCancel(validatedPath)
                return
              }
              onAddDirectory(validatedPath, choice === 'localSettings')
            }}
            onCancel={() => {
              if (canStepBackToInput) {
                setValidatedPath(null)
                return
              }
              onCancel(validatedPath)
            }}
          />
        </Box>
      )}
    </Dialog>
  )
}
