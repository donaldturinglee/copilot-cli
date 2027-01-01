import type { StructuredPatchHunk } from 'diff'
import React, { memo, useMemo } from 'react'
import { Box } from '../ink/components/box.js'
import { ThemedText } from './design_system/themed_text.js'
import {
  computeFileEditHunks,
  countHunkLineChanges,
  FileEditToolDiff,
} from './file_edit_tool_diff.js'
import { MessageResponse } from './message_response.js'

export type FileEditToolUpdatedMessageProps = {
  filePath: string
  oldString: string
  newString: string
  structuredPatch?: readonly StructuredPatchHunk[]
  width?: number
}

export const FileEditToolUpdatedMessage = memo(
  function FileEditToolUpdatedMessage({
    filePath,
    oldString,
    newString,
    structuredPatch,
    width = 76,
  }: FileEditToolUpdatedMessageProps): React.ReactNode {
    const hunks = useMemo(
      () =>
        computeFileEditHunks(filePath, oldString, newString, structuredPatch),
      [filePath, oldString, newString, structuredPatch],
    )
    const { added, removed } = useMemo(
      () => countHunkLineChanges(hunks),
      [hunks],
    )

    return (
      <MessageResponse>
        <Box flexDirection="column">
          <ThemedText dimColor>
            Added <ThemedText bold>{added}</ThemedText>{' '}
            {added === 1 ? 'line' : 'lines'}, removed{' '}
            <ThemedText bold>{removed}</ThemedText>{' '}
            {removed === 1 ? 'line' : 'lines'}
          </ThemedText>
          <FileEditToolDiff
            filePath={filePath}
            oldString={oldString}
            newString={newString}
            structuredPatch={hunks}
            width={width}
          />
        </Box>
      </MessageResponse>
    )
  },
)
