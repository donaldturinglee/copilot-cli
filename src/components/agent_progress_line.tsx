import React from 'react'
import { Box } from '../ink/components/box.js'
import { Text } from '../ink/components/text.js'
import { formatNumber } from '../utilities/format.js'
import type { Theme } from '../utilities/theme.js'
import { ThemedText } from './design_system/themed_text.js'

export interface AgentProgressLineProps {
  agentType: string
  description?: string
  name?: string
  descriptionColor?: keyof Theme
  taskDescription?: string
  toolUseCount: number
  tokens: number | null
  color?: keyof Theme
  isLast: boolean
  isResolved: boolean
  isError: boolean
  isAsync?: boolean
  shouldAnimate: boolean
  lastToolInfo?: string | null
  hideType?: boolean
}

export function AgentProgressLine({
  agentType,
  description,
  name,
  descriptionColor,
  taskDescription,
  toolUseCount,
  tokens,
  color,
  isLast,
  isResolved,
  isError: _isError,
  isAsync = false,
  shouldAnimate: _shouldAnimate,
  lastToolInfo,
  hideType = false,
}: AgentProgressLineProps): React.ReactNode {
  const treeChar = isLast ? '\u2514\u2500' : '\u251C\u2500'
  const isBackgrounded = isAsync && isResolved

  const getStatusText = (): string => {
    if (!isResolved) {
      return lastToolInfo || 'Initializing\u2026'
    }
    if (isBackgrounded) {
      return taskDescription ?? 'Running in the background'
    }
    return 'Done'
  }

  return (
    <Box flexDirection="column">
      <Box paddingLeft={3} flexDirection="row">
        <Text dimColor>{treeChar} </Text>
        <Text dimColor={!isResolved}>
          {hideType ? (
            <>
              <Text bold>{name ?? description ?? agentType}</Text>
              {name && description ? (
                <Text dimColor>: {description}</Text>
              ) : null}
            </>
          ) : (
            <>
              <ThemedText
                bold
                backgroundColor={color}
                color={color ? 'inverseText' : undefined}
              >
                {agentType}
              </ThemedText>
              {description ? (
                <>
                  {' ('}
                  <ThemedText
                    backgroundColor={descriptionColor}
                    color={descriptionColor ? 'inverseText' : undefined}
                  >
                    {description}
                  </ThemedText>
                  {')'}
                </>
              ) : null}
            </>
          )}
          {!isBackgrounded ? (
            <>
              {' \u00B7 '}
              {toolUseCount} tool {toolUseCount === 1 ? 'use' : 'uses'}
              {tokens !== null ? (
                <>
                  {' \u00B7 '}
                  {formatNumber(tokens)} tokens
                </>
              ) : null}
            </>
          ) : null}
        </Text>
      </Box>
      {!isBackgrounded ? (
        <Box paddingLeft={3} flexDirection="row">
          <Text dimColor>
            {isLast ? '   \u23BF  ' : '\u2502  \u23BF  '}
          </Text>
          <Text dimColor>{getStatusText()}</Text>
        </Box>
      ) : null}
    </Box>
  )
}
