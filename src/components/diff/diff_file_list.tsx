import React from 'react'
import { Box } from '../../ink/components/box.js'
import { ThemedText } from '../design_system/themed_text.js'

export type DiffChangeStatus = 'M' | 'A' | 'D' | 'R'

export type DiffFileListItem = {
  filePath: string
  status?: DiffChangeStatus
  added?: number
  removed?: number
}

export type DiffFileListProps = {
  files: readonly DiffFileListItem[]
  selectedIndex: number
  width?: number
  maxVisibleFiles?: number
}

function getStatusColor(
  status: DiffChangeStatus,
): 'success' | 'error' | 'suggestion' | 'warning' {
  switch (status) {
    case 'A':
      return 'success'
    case 'D':
      return 'error'
    case 'R':
      return 'suggestion'
    case 'M':
      return 'warning'
  }
}

export function DiffFileList({
  files,
  selectedIndex,
  width = 32,
  maxVisibleFiles = 14,
}: DiffFileListProps): React.ReactNode {
  const safeSelected =
    files.length === 0
      ? 0
      : Math.max(0, Math.min(selectedIndex, files.length - 1))

  const half = Math.floor(maxVisibleFiles / 2)
  const windowStart =
    files.length <= maxVisibleFiles
      ? 0
      : Math.max(
          0,
          Math.min(safeSelected - half, files.length - maxVisibleFiles),
        )
  const visible = files.slice(windowStart, windowStart + maxVisibleFiles)

  return (
    <Box flexDirection="column" width={width}>
      <ThemedText bold color="inactive">
        Files ({files.length})
      </ThemedText>
      {visible.map((item, offset) => {
        const actualIdx = windowStart + offset
        const active = actualIdx === safeSelected
        const status = item.status ?? 'M'
        const added = item.added ?? 0
        const removed = item.removed ?? 0

        return (
          <Box
            key={`${item.filePath}:${actualIdx}`}
            flexDirection="row"
            justifyContent="space-between"
            gap={1}
          >
            <Box flexDirection="row" gap={1} flexShrink={1}>
              <ThemedText
                bold={active}
                color={active ? 'suggestion' : 'inactive'}
              >
                {active ? '❯' : ' '}
              </ThemedText>
              <ThemedText bold color={getStatusColor(status)}>
                {status}
              </ThemedText>
              <ThemedText
                bold={active}
                color={active ? 'claude' : 'text'}
                wrap="truncate-start"
              >
                {item.filePath}
              </ThemedText>
            </Box>
            <Box flexDirection="row" gap={1} flexShrink={0}>
              <ThemedText color="success" dimColor={!active && added === 0}>
                +{added}
              </ThemedText>
              <ThemedText color="error" dimColor={!active && removed === 0}>
                -{removed}
              </ThemedText>
            </Box>
          </Box>
        )
      })}
      {files.length > maxVisibleFiles ? (
        <ThemedText dimColor>
          Showing {windowStart + 1}–{windowStart + visible.length} of{' '}
          {files.length}
        </ThemedText>
      ) : null}
    </Box>
  )
}
