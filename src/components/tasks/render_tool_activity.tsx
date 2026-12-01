import React from 'react'
import { Box } from '../../ink/components/box.js'
import { Text } from '../../ink/components/text.js'
import type { ToolActivity } from '../../tasks/types.js'
import { findToolByName, type Tools } from '../../tool.js'
import type { ThemeName } from '../../utilities/theme.js'

/**
 * Renders a single `ToolActivity` line using the matching tool's
 * `userFacingName` and optional `renderToolUseMessage` formatter.
 */
export function renderToolActivity(
  activity: ToolActivity,
  tools: Tools,
  theme: ThemeName,
): React.ReactNode {
  const { toolName, input } = activity
  const tool = findToolByName(tools, toolName)
  if (!tool) {
    return (
      <Text dimColor>
        {activity.activityDescription ?? toolName}
      </Text>
    )
  }

  const displayName = tool.userFacingName(input)
  const renderedMessage = tool.renderToolUseMessage?.(input, {
    theme,
    verbose: false,
  })

  const messageNode =
    typeof renderedMessage === 'string' ||
    typeof renderedMessage === 'number' ||
    React.isValidElement(renderedMessage)
      ? renderedMessage
      : null

  const hasContent =
    messageNode !== null && messageNode !== ''

  return (
    <Box>
      <Text bold dimColor>
        {displayName}
      </Text>
      {hasContent ? (
        <Text dimColor>({messageNode})</Text>
      ) : null}
    </Box>
  )
}
