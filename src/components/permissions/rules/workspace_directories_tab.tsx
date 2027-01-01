import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { getOriginalCwd } from '../../../bootstrap/state.js'
import { FIGURES } from '../../../constants/figures.js'
import { useTerminalSize } from '../../../hooks/use_terminal_size.js'
import { Box } from '../../../ink/components/box.js'
import { useInput } from '../../../ink/hooks/use_input.js'
import type {
  PermissionUpdate,
  ToolPermissionContext,
  WorkingDirectorySource,
} from '../../../types/permissions.js'
import type { DeepImmutable } from '../../../types/utils.js'
import { ThemedText } from '../../design_system/themed_text.js'
import { TextInput } from '../../text_input.js'
import type { EditableRuleDestination } from './add_permission_rule.js'
import {
  formatRuleSourceBadge,
  isRemovableRuleSource,
} from './permission_rule_list.js'

export type WorkspaceDirectoryEntry = {
  path: string
  source: WorkingDirectorySource
}

const DESTINATIONS: readonly EditableRuleDestination[] = [
  'session',
  'localSettings',
  'projectSettings',
  'userSettings',
]

export function collectWorkspaceDirectories(
  context: DeepImmutable<ToolPermissionContext>,
): WorkspaceDirectoryEntry[] {
  const result: WorkspaceDirectoryEntry[] = []
  for (const [keyPath, entry] of context.additionalWorkingDirectories.entries()) {
    result.push({
      path: entry.path || keyPath,
      source: entry.source,
    })
  }
  return result
}

export type WorkspaceDirectoriesTabProps = {
  permissionContext: DeepImmutable<ToolPermissionContext>
  defaultDestination?: EditableRuleDestination
  isActive?: boolean
  onModeChange?: (isAdding: boolean) => void
  onApplyUpdate: (update: PermissionUpdate) => void
}

export function WorkspaceDirectoriesTab({
  permissionContext,
  defaultDestination = 'localSettings',
  isActive = true,
  onModeChange,
  onApplyUpdate,
}: WorkspaceDirectoriesTabProps): React.ReactNode {
  const directories = useMemo(
    () => collectWorkspaceDirectories(permissionContext),
    [permissionContext],
  )
  const [selectedIndex, setSelectedIndex] = useState(0)
  const [isAdding, setIsAdding] = useState(false)
  const [dirInput, setDirInput] = useState('')
  const [destination, setDestination] =
    useState<EditableRuleDestination>(defaultDestination)
  const [activeAddField, setActiveAddField] = useState<'path' | 'destination'>(
    'path',
  )
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  const setAddingMode = useCallback(
    (next: boolean) => {
      setIsAdding(next)
      onModeChange?.(next)
      if (!next) {
        setDirInput('')
        setErrorMessage(null)
        setActiveAddField('path')
      }
    },
    [onModeChange],
  )

  useEffect(() => {
    setSelectedIndex(prev =>
      directories.length === 0 ? 0 : Math.min(prev, directories.length - 1),
    )
  }, [directories.length])

  const submitNewDirectory = useCallback(
    (rawValue?: string) => {
      const trimmed = (rawValue ?? dirInput).trim()
      if (!trimmed) {
        setErrorMessage('Directory path cannot be empty.')
        return
      }
      if (trimmed.includes('\0')) {
        setErrorMessage('Directory path cannot contain null bytes.')
        return
      }
      onApplyUpdate({
        type: 'addDirectories',
        destination,
        directories: [trimmed],
      })
      setAddingMode(false)
    },
    [destination, dirInput, onApplyUpdate, setAddingMode],
  )

  const { columns } = useTerminalSize()
  const inputViewportWidth = Math.max(24, Math.min(52, columns - 18))

  useInput(
    (input, key, event) => {
      if (isAdding) {
        if (key.escape) {
          setAddingMode(false)
          event.stopImmediatePropagation()
          return
        }
        if (key.tab) {
          setActiveAddField(curr => (curr === 'path' ? 'destination' : 'path'))
          event.stopImmediatePropagation()
          return
        }
        if (key.upArrow) {
          setActiveAddField('path')
          event.stopImmediatePropagation()
          return
        }
        if (key.downArrow) {
          setActiveAddField('destination')
          event.stopImmediatePropagation()
          return
        }
        if (activeAddField === 'destination') {
          if (key.leftArrow || key.rightArrow || input === ' ') {
            const delta = key.leftArrow ? -1 : 1
            setDestination(curr => {
              const idx = DESTINATIONS.indexOf(curr)
              return (
                DESTINATIONS[
                  (idx + delta + DESTINATIONS.length) % DESTINATIONS.length
                ] ?? 'localSettings'
              )
            })
            event.stopImmediatePropagation()
            return
          }
          if (key.return) {
            submitNewDirectory()
            event.stopImmediatePropagation()
          }
        }
        return
      }

      if (input === 'a' || input === '+') {
        setAddingMode(true)
        event.stopImmediatePropagation()
        return
      }

      if (directories.length === 0) return

      if (key.upArrow || input === 'k') {
        setSelectedIndex(i => Math.max(0, i - 1))
        event.stopImmediatePropagation()
        return
      }
      if (key.downArrow || input === 'j') {
        setSelectedIndex(i => Math.min(directories.length - 1, i + 1))
        event.stopImmediatePropagation()
        return
      }
      if (input === 'd' || key.delete || key.backspace) {
        const entry = directories[selectedIndex]
        if (entry && isRemovableRuleSource(entry.source)) {
          onApplyUpdate({
            type: 'removeDirectories',
            destination: entry.source,
            directories: [entry.path],
          })
          event.stopImmediatePropagation()
        }
      }
    },
    { isActive },
  )

  if (isAdding) {
    return (
      <Box flexDirection="column" gap={1}>
        <ThemedText bold color="suggestion">
          Add Workspace Directory
        </ThemedText>
        <Box flexDirection="row" gap={1}>
          <ThemedText
            bold={activeAddField === 'path'}
            color={activeAddField === 'path' ? 'suggestion' : 'inactive'}
          >
            {activeAddField === 'path' ? '❯' : ' '} Path:
          </ThemedText>
          <TextInput
            value={dirInput}
            onChange={val => {
              setDirInput(val)
              setErrorMessage(null)
            }}
            onSubmit={val => submitNewDirectory(val)}
            placeholder="e.g. ../shared-lib or D:/Projects/common"
            isActive={isActive && activeAddField === 'path'}
            viewportWidth={inputViewportWidth}
          />
        </Box>
        <Box flexDirection="row" flexWrap="wrap" gap={1}>
          <ThemedText
            bold={activeAddField === 'destination'}
            color={activeAddField === 'destination' ? 'suggestion' : 'inactive'}
          >
            {activeAddField === 'destination' ? '❯' : ' '} Scope:
          </ThemedText>
          {DESTINATIONS.map(d => {
            const selected = d === destination
            return (
              <ThemedText
                key={d}
                bold={selected}
                underline={selected}
                color={selected ? 'suggestion' : 'inactive'}
              >
                [{d}]
              </ThemedText>
            )
          })}
        </Box>
        {errorMessage ? (
          <ThemedText color="error">{errorMessage}</ThemedText>
        ) : null}
        <ThemedText dimColor>
          Tab/Up/Down switch fields · Left/Right scope · Enter add · Esc cancel
        </ThemedText>
      </Box>
    )
  }

  const MAX_VISIBLE = 8
  const startIdx = Math.max(
    0,
    Math.min(
      selectedIndex - Math.floor(MAX_VISIBLE / 2),
      Math.max(0, directories.length - MAX_VISIBLE),
    ),
  )
  const endIdx = Math.min(directories.length, startIdx + MAX_VISIBLE)
  const visibleDirs = directories.slice(startIdx, endIdx)
  const hiddenAbove = startIdx
  const hiddenBelow = Math.max(0, directories.length - endIdx)

  return (
    <Box flexDirection="column" gap={1}>
      <ThemedText dimColor>
        - {getOriginalCwd()} (Original working directory)
      </ThemedText>
      {directories.length === 0 ? (
        <ThemedText dimColor>
          No additional workspace directories configured.
        </ThemedText>
      ) : (
        <Box flexDirection="column">
          {hiddenAbove > 0 ? (
            <Box paddingLeft={2}>
              <ThemedText dimColor>
                {FIGURES.arrowUp} {hiddenAbove} more above
              </ThemedText>
            </Box>
          ) : null}
          {visibleDirs.map((dir, relIdx) => {
            const idx = startIdx + relIdx
            const focused = isActive && idx === selectedIndex
            const removable = isRemovableRuleSource(dir.source)
            return (
              <Box
                key={`${dir.path}:${dir.source}`}
                flexDirection="row"
                flexWrap="wrap"
                gap={1}
              >
                <ThemedText
                  bold={focused}
                  color={focused ? 'suggestion' : 'inactive'}
                >
                  {focused ? '❯' : ' '}
                </ThemedText>
                <ThemedText bold={focused}>{dir.path}</ThemedText>
                <ThemedText color="suggestion" dimColor={!focused}>
                  {formatRuleSourceBadge(dir.source)}
                </ThemedText>
                {focused ? (
                  removable ? (
                    <ThemedText color="error" dimColor>
                      [d: Remove]
                    </ThemedText>
                  ) : (
                    <ThemedText dimColor>(read-only)</ThemedText>
                  )
                ) : null}
              </Box>
            )
          })}
          {hiddenBelow > 0 ? (
            <Box paddingLeft={2}>
              <ThemedText dimColor>
                {FIGURES.arrowDown} {hiddenBelow} more below
              </ThemedText>
            </Box>
          ) : null}
        </Box>
      )}
      <Box flexDirection="row" flexWrap="wrap" gap={2}>
        <ThemedText color="suggestion" dimColor={!isActive}>
          + Press &apos;a&apos; to add directory
        </ThemedText>
        {directories.length > 0 ? (
          <ThemedText dimColor>
            Up/Down select · &apos;d&apos; remove directory
          </ThemedText>
        ) : null}
      </Box>
    </Box>
  )
}
