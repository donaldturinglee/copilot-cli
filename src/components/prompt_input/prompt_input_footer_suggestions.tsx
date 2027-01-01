import React, { memo } from 'react'
import { useTerminalSize } from '../../hooks/use_terminal_size.js'
import { Box } from '../../ink/components/box.js'
import { Text } from '../../ink/components/text.js'
import { stringWidth } from '../../ink/string_width.js'
import {
  truncatePath,
  truncateToWidth,
} from '../../utilities/logo_v2_utils.js'
import type { ThemeColorKey } from '../design_system/color.js'
import { ThemedText } from '../design_system/themed_text.js'

export type FooterSuggestionItem = {
  id: string
  displayText: string
  tag?: string
  description?: string
  color?: ThemeColorKey
}

export const OVERLAY_MAX_ITEMS = 5

function getUnifiedIcon(itemId: string, displayText: string): string | null {
  if (itemId.startsWith('file-') || displayText.startsWith('@')) return '+'
  if (itemId.startsWith('mcp-resource-')) return '◇'
  if (itemId.startsWith('agent-')) return '*'
  return null
}

const SuggestionItemRow = memo(function SuggestionItemRow({
  item,
  maxColumnWidth,
  isSelected,
}: {
  item: FooterSuggestionItem
  maxColumnWidth?: number
  isSelected: boolean
}): React.ReactNode {
  const { columns } = useTerminalSize()
  const unifiedIcon = getUnifiedIcon(item.id, item.displayText)

  if (unifiedIcon !== null) {
    const textColor: ThemeColorKey | undefined = isSelected
      ? 'suggestion'
      : undefined
    const dimColor = !isSelected
    const rawDisplay = item.displayText.replace(/^@/, '')
    const isFile = unifiedIcon === '+'
    const isMcpResource = unifiedIcon === '◇'
    const iconWidth = 2
    const paddingWidth = 4
    const separatorWidth = item.description ? 3 : 0

    let displayText: string
    if (isFile) {
      const descReserve = item.description
        ? Math.min(20, stringWidth(item.description))
        : 0
      const maxPathLen = Math.max(
        12,
        columns - iconWidth - paddingWidth - separatorWidth - descReserve,
      )
      displayText = truncatePath(rawDisplay, maxPathLen)
    } else if (isMcpResource) {
      displayText = truncateToWidth(rawDisplay, 30)
    } else {
      displayText = rawDisplay
    }

    const availWidth =
      columns -
      iconWidth -
      stringWidth(displayText) -
      separatorWidth -
      paddingWidth

    const lineContent = item.description
      ? `${unifiedIcon} ${displayText} – ${truncateToWidth(item.description.replace(/\s+/g, ' '), Math.max(0, availWidth))}`
      : `${unifiedIcon} ${displayText}`

    return (
      <ThemedText color={textColor} dimColor={dimColor} wrap="truncate-end">
        {lineContent}
      </ThemedText>
    )
  }

  const maxNameWidth = Math.max(12, Math.floor(columns * 0.4))
  const displayTextWidth = Math.min(
    maxColumnWidth ?? stringWidth(item.displayText) + 5,
    maxNameWidth,
  )
  const textColor = item.color ?? (isSelected ? 'suggestion' : undefined)
  const shouldDim = !isSelected

  let displayText = item.displayText
  if (stringWidth(displayText) > displayTextWidth - 2) {
    displayText = truncateToWidth(displayText, displayTextWidth - 2)
  }
  const paddedDisplayText =
    displayText +
    ' '.repeat(Math.max(0, displayTextWidth - stringWidth(displayText)))

  const tagText = item.tag ? `[${item.tag}] ` : ''
  const descriptionWidth = Math.max(
    0,
    columns - displayTextWidth - stringWidth(tagText) - 4,
  )
  const truncatedDescription = item.description
    ? truncateToWidth(item.description.replace(/\s+/g, ' '), descriptionWidth)
    : ''

  return (
    <Text wrap="truncate-end">
      <ThemedText color={textColor} dimColor={shouldDim}>
        {paddedDisplayText}
      </ThemedText>
      {tagText ? <ThemedText dimColor>{tagText}</ThemedText> : null}
      <ThemedText
        color={isSelected ? 'suggestion' : undefined}
        dimColor={!isSelected}
      >
        {truncatedDescription}
      </ThemedText>
    </Text>
  )
})

export type PromptInputFooterSuggestionsProps = {
  suggestions: readonly FooterSuggestionItem[]
  selectedSuggestion: number
  maxColumnWidth?: number
  overlay?: boolean
}

export function PromptInputFooterSuggestions({
  suggestions,
  selectedSuggestion,
  maxColumnWidth: propMaxColWidth,
  overlay = false,
}: PromptInputFooterSuggestionsProps): React.ReactNode {
  const { rows } = useTerminalSize()
  if (suggestions.length === 0) return null

  const maxVisibleItems = overlay
    ? OVERLAY_MAX_ITEMS
    : Math.max(3, Math.min(8, rows - 10))
  const clampedIdx = Math.max(
    0,
    Math.min(selectedSuggestion, suggestions.length - 1),
  )
  const startIndex = Math.max(
    0,
    Math.min(
      clampedIdx - Math.floor(maxVisibleItems / 2),
      Math.max(0, suggestions.length - maxVisibleItems),
    ),
  )
  const visible = suggestions.slice(startIndex, startIndex + maxVisibleItems)
  const computedMaxWidth =
    propMaxColWidth ??
    Math.max(...suggestions.map(s => stringWidth(s.displayText))) + 5

  return (
    <Box flexDirection="column">
      {visible.map((item, idx) => (
        <SuggestionItemRow
          key={item.id}
          item={item}
          maxColumnWidth={computedMaxWidth}
          isSelected={startIndex + idx === clampedIdx}
        />
      ))}
    </Box>
  )
}
