import React, { useCallback } from 'react'
import type { PromptHistoryEntry } from '../history.js'
import { useHistorySearch } from '../hooks/use_history_search.js'
import { useTerminalSize } from '../hooks/use_terminal_size.js'
import type { InputEvent } from '../ink/events/input_event.js'
import type { Key } from '../ink/events/keyboard_event.js'
import { Box } from '../ink/components/box.js'
import { Text } from '../ink/components/text.js'
import { useInput } from '../ink/hooks/use_input.js'
import { Byline } from './design_system/byline.js'
import { Dialog } from './design_system/dialog.js'
import { KeyboardShortcutHint } from './design_system/keyboard_shortcut_hint.js'
import { ThemedText } from './design_system/themed_text.js'

export type HistorySearchDialogProps = {
  entries: readonly PromptHistoryEntry[]
  onAccept: (display: string, executeImmediately: boolean) => void
  onCancel: () => void
}

/**
 * `Ctrl+R` reverse incremental search dialog over `~/.copilot/history.jsonl`.
 */
export function HistorySearchDialog({
  entries,
  onAccept,
  onCancel,
}: HistorySearchDialogProps): React.ReactNode {
  const { rows } = useTerminalSize()
  const { query, setQuery, matches, selectedIndex, selectedEntry, nextMatch, prevMatch } =
    useHistorySearch(entries)

  useInput(
    useCallback(
      (input: string, key: Key, event: InputEvent) => {
        if (event.immediatePropagationStopped) return
        if (key.escape || (key.ctrl && input.toLowerCase() === 'c')) {
          onCancel()
          event.stopImmediatePropagation()
          return
        }
        if (key.ctrl && input.toLowerCase() === 'r') {
          nextMatch()
          event.stopImmediatePropagation()
          return
        }
        if (key.downArrow) {
          nextMatch()
          event.stopImmediatePropagation()
          return
        }
        if (key.upArrow) {
          prevMatch()
          event.stopImmediatePropagation()
          return
        }
        if (key.tab) {
          if (selectedEntry) onAccept(selectedEntry.display, false)
          else onCancel()
          event.stopImmediatePropagation()
          return
        }
        if (key.return) {
          if (selectedEntry) onAccept(selectedEntry.display, true)
          else onCancel()
          event.stopImmediatePropagation()
          return
        }
        if (key.ctrl && input.toLowerCase() === 'u') {
          setQuery('')
          event.stopImmediatePropagation()
          return
        }
        if (key.ctrl && input.toLowerCase() === 'w') {
          setQuery(query.replace(/\S+\s*$/, ''))
          event.stopImmediatePropagation()
          return
        }
        if (key.backspace || key.delete) {
          setQuery(query.slice(0, -1))
          event.stopImmediatePropagation()
          return
        }
        if (input && !key.ctrl && !key.meta && !/[\x00-\x1f\x7f]/.test(input)) {
          setQuery(query + input)
          event.stopImmediatePropagation()
        }
      },
      [query, setQuery, nextMatch, prevMatch, selectedEntry, onAccept, onCancel],
    ),
  )

  const pageSize = Math.max(4, Math.min(8, rows - 10))
  const windowStart = Math.max(
    0,
    Math.min(
      selectedIndex - Math.floor(pageSize / 2),
      Math.max(0, matches.length - pageSize),
    ),
  )
  const windowSlice = matches.slice(windowStart, windowStart + pageSize)
  const moreAbove = windowStart
  const moreBelow = Math.max(0, matches.length - (windowStart + windowSlice.length))

  return (
    <Dialog
      title="History Search (Ctrl+R)"
      onCancel={onCancel}
      isCancelActive={false}
      footer={
        <Byline>
          <KeyboardShortcutHint shortcut="Enter" action="to run" />
          <KeyboardShortcutHint shortcut="Tab" action="to edit" />
          <KeyboardShortcutHint shortcut="Ctrl+R/↑/↓" action="navigate" />
          <KeyboardShortcutHint shortcut="Esc" action="to cancel" />
        </Byline>
      }
    >
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="row" gap={1}>
          <ThemedText color="suggestion" bold>
            Search:
          </ThemedText>
          <Text>
            {query}
            <Text inverse> </Text>
          </Text>
          <ThemedText dimColor>({matches.length} matches)</ThemedText>
        </Box>
        {matches.length === 0 ? (
          <ThemedText dimColor>No matching history entries.</ThemedText>
        ) : (
          <Box flexDirection="column">
            {moreAbove > 0 ? (
              <ThemedText dimColor>↑ {moreAbove} more above</ThemedText>
            ) : null}
            {windowSlice.map((entry, idx) => {
              const absoluteIdx = windowStart + idx
              const isSelected = absoluteIdx === selectedIndex
              return (
                <Box
                  key={`${entry.timestamp}-${absoluteIdx}`}
                  flexDirection="row"
                  gap={1}
                >
                  <ThemedText color={isSelected ? 'claude' : 'subtle'}>
                    {isSelected ? '❯' : ' '}
                  </ThemedText>
                  <ThemedText
                    color={isSelected ? 'claude' : 'text'}
                    bold={isSelected}
                    wrap="truncate-end"
                  >
                    {entry.display.replace(/\n/g, ' ↵ ')}
                  </ThemedText>
                </Box>
              )
            })}
            {moreBelow > 0 ? (
              <ThemedText dimColor>↓ {moreBelow} more below</ThemedText>
            ) : null}
          </Box>
        )}
      </Box>
    </Dialog>
  )
}
