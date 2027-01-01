import React, { memo } from 'react'
import { Box } from '../ink/components/box.js'
import { ThemedText } from './design_system/themed_text.js'
import { FileEditToolDiff } from './file_edit_tool_diff.js'
import { FilePathLink } from './file_path_link.js'
import { MessageResponse } from './message_response.js'

export type FileEditToolUseRejectedMessageProps = {
  filePath: string
  oldString: string
  newString: string
  reason?: string
  width?: number
}

export const FileEditToolUseRejectedMessage = memo(
  function FileEditToolUseRejectedMessage({
    filePath,
    oldString,
    newString,
    width = 76,
  }: FileEditToolUseRejectedMessageProps): React.ReactNode {
    const actionLabel = oldString ? 'update' : 'create'
    return (
      <MessageResponse>
        <Box flexDirection="column">
          <Box flexDirection="row" gap={1}>
            <ThemedText color="subtle">
              User rejected {actionLabel} to
            </ThemedText>
            <FilePathLink filePath={filePath} />
          </Box>
          {oldString || newString ? (
            <FileEditToolDiff
              filePath={filePath}
              oldString={oldString}
              newString={newString}
              width={width}
              dim={true}
            />
          ) : null}
        </Box>
      </MessageResponse>
    )
  },
)
