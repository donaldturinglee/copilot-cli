import React from 'react'
import { useTerminalSize } from '../hooks/use_terminal_size.js'
import { Box } from '../ink/components/box.js'
import { ThemedBox } from './design_system/themed_box.js'
import { ThemedText } from './design_system/themed_text.js'

export type SearchBoxProps = {
  query: string
  placeholder?: string
  prefix?: string
  cursorOffset?: number
  matchCount?: number
  activeMatchIndex?: number
  isFocused?: boolean
  borderless?: boolean
}

/**
 * 1:1 `v1` `<SearchBox>` with `⌕` prefix, dimmed border when unfocused,
 * horizontal cursor viewport windowing for narrow 60–80 col terminals,
 * and an inverse block cursor when focused.
 */
export function SearchBox({
  query,
  placeholder = 'Search…',
  prefix = '⌕',
  cursorOffset,
  matchCount,
  activeMatchIndex = 0,
  isFocused = true,
  borderless = false,
}: SearchBoxProps): React.ReactNode {
  const { columns } = useTerminalSize()
  const offset = Math.max(
    0,
    Math.min(query.length, cursorOffset ?? query.length),
  )

  const badgeReserve = matchCount !== undefined ? 14 : 4
  const maxQueryChars = Math.max(12, columns - 10 - badgeReserve)
  let visStart = 0
  let visEnd = query.length
  if (query.length > maxQueryChars) {
    const innerBudget = Math.max(8, maxQueryChars - 2)
    visStart = Math.max(
      0,
      Math.min(
        offset - Math.floor(innerBudget * 0.7),
        query.length - innerBudget,
      ),
    )
    visEnd = Math.min(query.length, visStart + innerBudget)
  }
  const hasLeftEllipsis = visStart > 0
  const hasRightEllipsis = visEnd < query.length
  const visibleSlice = query.slice(visStart, visEnd)
  const relOffset = Math.max(
    0,
    Math.min(visibleSlice.length, offset - visStart),
  )

  return (
    <ThemedBox
      flexShrink={0}
      flexDirection="row"
      justifyContent="space-between"
      borderStyle={borderless ? undefined : 'round'}
      borderColor={isFocused ? 'suggestion' : undefined}
      borderDimColor={!isFocused}
      paddingX={borderless ? 0 : 1}
    >
      <Box flexDirection="row" flexShrink={1} overflow="hidden">
        <ThemedText
          color={isFocused ? 'suggestion' : undefined}
          dimColor={!isFocused}
        >
          {prefix}{' '}
        </ThemedText>
        {isFocused ? (
          query.length > 0 ? (
            <>
              {hasLeftEllipsis ? <ThemedText dimColor>…</ThemedText> : null}
              <ThemedText>{visibleSlice.slice(0, relOffset)}</ThemedText>
              <ThemedText inverse>
                {relOffset < visibleSlice.length
                  ? visibleSlice[relOffset]
                  : ' '}
              </ThemedText>
              {relOffset < visibleSlice.length ? (
                <ThemedText>{visibleSlice.slice(relOffset + 1)}</ThemedText>
              ) : null}
              {hasRightEllipsis ? <ThemedText dimColor>…</ThemedText> : null}
            </>
          ) : placeholder.length > 0 ? (
            <>
              <ThemedText inverse>{placeholder.charAt(0)}</ThemedText>
              <ThemedText dimColor wrap="truncate-end">
                {placeholder.slice(1)}
              </ThemedText>
            </>
          ) : (
            <ThemedText inverse> </ThemedText>
          )
        ) : query.length > 0 ? (
          <ThemedText wrap="truncate-end">{visibleSlice}</ThemedText>
        ) : (
          <ThemedText dimColor wrap="truncate-end">
            {placeholder}
          </ThemedText>
        )}
      </Box>

      {matchCount !== undefined ? (
        <Box flexShrink={0} marginLeft={1}>
          <ThemedText dimColor>
            {matchCount === 0
              ? '0 matches'
              : `${Math.min(activeMatchIndex + 1, matchCount)}/${matchCount}`}
          </ThemedText>
        </Box>
      ) : null}
    </ThemedBox>
  )
}
