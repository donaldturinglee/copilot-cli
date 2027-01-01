import React from 'react'
import { Box } from '../../ink/components/box.js'
import { Text } from '../../ink/components/text.js'
import { stringWidth } from '../../ink/string_width.js'
import { truncateToWidth } from '../../utilities/logo_v2_utils.js'
import { ThemedText } from '../design_system/themed_text.js'

export type FeedLine = {
  text: string
  timestamp?: string
}

export type FeedConfig = {
  title: string
  lines: FeedLine[]
  footer?: string
  emptyMessage?: string
  customContent?: { content: React.ReactNode; width: number }
}

export type FeedProps = {
  config: FeedConfig
  actualWidth: number
}

export function calculateFeedWidth(config: FeedConfig): number {
  const { title, lines, footer, emptyMessage, customContent } = config
  let maxWidth = stringWidth(title)

  if (customContent !== undefined) {
    maxWidth = Math.max(maxWidth, customContent.width)
  } else if (lines.length === 0 && emptyMessage) {
    maxWidth = Math.max(maxWidth, stringWidth(emptyMessage))
  } else {
    const gap = '  '
    const maxTimestampWidth = Math.max(
      0,
      ...lines.map(line => (line.timestamp ? stringWidth(line.timestamp) : 0)),
    )
    for (const line of lines) {
      const timestampWidth = maxTimestampWidth > 0 ? maxTimestampWidth : 0
      const lineWidth =
        stringWidth(line.text) +
        (timestampWidth > 0 ? timestampWidth + gap.length : 0)
      maxWidth = Math.max(maxWidth, lineWidth)
    }
  }

  if (footer) {
    maxWidth = Math.max(maxWidth, stringWidth(footer))
  }
  return maxWidth
}

export function Feed({ config, actualWidth }: FeedProps): React.ReactNode {
  const { title, lines, footer, emptyMessage, customContent } = config
  const gap = '  '
  const maxTimestampWidth = Math.max(
    0,
    ...lines.map(line => (line.timestamp ? stringWidth(line.timestamp) : 0)),
  )

  return (
    <Box flexDirection="column" width={actualWidth}>
      <ThemedText bold color="claude">
        {title}
      </ThemedText>
      {customContent ? (
        <>
          {customContent.content}
          {footer ? (
            <ThemedText dimColor italic>
              {truncateToWidth(footer, actualWidth)}
            </ThemedText>
          ) : null}
        </>
      ) : lines.length === 0 && emptyMessage ? (
        <ThemedText dimColor>
          {truncateToWidth(emptyMessage, actualWidth)}
        </ThemedText>
      ) : (
        <>
          {lines.map((line, index) => {
            const textWidth = Math.max(
              10,
              actualWidth -
                (maxTimestampWidth > 0 ? maxTimestampWidth + gap.length : 0),
            )
            return (
              <Text key={index}>
                {maxTimestampWidth > 0 ? (
                  <>
                    <ThemedText dimColor>
                      {(line.timestamp || '').padEnd(maxTimestampWidth)}
                    </ThemedText>
                    {gap}
                  </>
                ) : null}
                <ThemedText>{truncateToWidth(line.text, textWidth)}</ThemedText>
              </Text>
            )
          })}
          {footer ? (
            <ThemedText dimColor italic>
              {truncateToWidth(footer, actualWidth)}
            </ThemedText>
          ) : null}
        </>
      )}
    </Box>
  )
}
