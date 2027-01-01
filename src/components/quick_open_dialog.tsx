import { existsSync, readFileSync, statSync } from 'fs'
import { resolve } from 'path'
import React, { useMemo, useState } from 'react'
import { FIGURES } from '../constants/figures.js'
import { useTerminalSize } from '../hooks/use_terminal_size.js'
import { Box } from '../ink/components/box.js'
import { useInput } from '../ink/hooks/use_input.js'
import { getCwd } from '../utilities/cwd.js'
import type { FileSuggestionEngine } from '../utilities/suggestions/file_suggestions.js'
import { Byline } from './design_system/byline.js'
import { Dialog } from './design_system/dialog.js'
import { KeyboardShortcutHint } from './design_system/keyboard_shortcut_hint.js'
import { ThemedBox } from './design_system/themed_box.js'
import { ThemedText } from './design_system/themed_text.js'
import { TextInput } from './text_input.js'

export type QuickOpenDialogProps = {
  fileEngine: FileSuggestionEngine
  cwd?: string
  onSelectFile: (filePath: string) => void
  onSelectRawPath?: (filePath: string) => void
  onCancel: () => void
}

function readPreviewSnippet(baseDir: string, relPath: string): string[] | null {
  if (!relPath) return null
  try {
    const full = resolve(baseDir, relPath)
    if (!existsSync(full)) return null
    const st = statSync(full)
    if (!st.isFile() || st.size > 64 * 1024) return null
    const buf = readFileSync(full)
    if (buf.includes(0)) return ['(binary file)']
    return buf
      .toString('utf8')
      .replace(/\r\n/g, '\n')
      .split('\n')
      .slice(0, 6)
  } catch {
    return null
  }
}

/**
 * `Ctrl+Shift+P` sub-millisecond fuzzy file quick-open backed by `FileIndex`.
 */
export function QuickOpenDialog({
  fileEngine,
  cwd,
  onSelectFile,
  onSelectRawPath,
  onCancel,
}: QuickOpenDialogProps): React.ReactNode {
  const { columns, rows } = useTerminalSize()
  const [query, setQuery] = useState('')
  const [selectedIdx, setSelectedIdx] = useState(0)
  const results = useMemo(
    () => fileEngine.search(query, { limit: 40 }),
    [fileEngine, query],
  )
  const safeIdx =
    results.length === 0 ? 0 : Math.min(selectedIdx, results.length - 1)
  const focusedPath = results[safeIdx]?.displayText.replace(/^@/, '') ?? ''
  const previewLines = useMemo(
    () =>
      rows >= 20 && focusedPath
        ? readPreviewSnippet(cwd ?? getCwd(), focusedPath)
        : null,
    [cwd, focusedPath, rows],
  )

  useInput((_input, key, event) => {
    if (results.length === 0) return
    if (key.downArrow) {
      setSelectedIdx(prev => (prev + 1) % results.length)
      event.stopImmediatePropagation()
    } else if (key.upArrow) {
      setSelectedIdx(prev => (prev - 1 + results.length) % results.length)
      event.stopImmediatePropagation()
    } else if (key.tab && focusedPath) {
      if (key.shift && onSelectRawPath) {
        onSelectRawPath(focusedPath)
      } else {
        onSelectFile(focusedPath)
      }
      event.stopImmediatePropagation()
    }
  })

  const maxVisible = Math.max(4, Math.min(8, rows - (previewLines ? 17 : 10)))
  const windowStart = Math.max(
    0,
    Math.min(
      safeIdx - Math.floor(maxVisible / 2),
      Math.max(0, results.length - maxVisible),
    ),
  )
  const windowEnd = Math.min(results.length, windowStart + maxVisible)
  const visibleResults = results.slice(windowStart, windowEnd)
  const hiddenAbove = windowStart
  const hiddenBelow = Math.max(0, results.length - windowEnd)

  return (
    <Dialog
      title="Quick Open File"
      onCancel={onCancel}
      footer={
        <Byline>
          <KeyboardShortcutHint shortcut="↑/↓" action="navigate" />
          <KeyboardShortcutHint shortcut="Enter/Tab" action="insert @file" />
          {onSelectRawPath ? (
            <KeyboardShortcutHint shortcut="Shift+Tab" action="insert path" />
          ) : null}
          <KeyboardShortcutHint shortcut="Esc" action="cancel" />
        </Byline>
      }
    >
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="row" gap={1}>
          <ThemedText color="suggestion" bold>
            @
          </ThemedText>
          <TextInput
            value={query}
            onChange={next => {
              setQuery(next)
              setSelectedIdx(0)
            }}
            onSubmit={() => {
              const picked = results[safeIdx]
              if (picked) {
                onSelectFile(picked.displayText.replace(/^@/, ''))
              } else {
                onCancel()
              }
            }}
            placeholder="Type file path…"
            viewportWidth={Math.max(20, Math.min(64, columns - 12))}
          />
        </Box>
        {results.length === 0 ? (
          <ThemedText dimColor>No matching files.</ThemedText>
        ) : (
          <Box flexDirection="column">
            {hiddenAbove > 0 ? (
              <ThemedText dimColor>
                {'  '}
                {FIGURES.arrowUp} {hiddenAbove} more above
              </ThemedText>
            ) : null}
            {visibleResults.map((item, relIdx) => {
              const idx = windowStart + relIdx
              return (
                <ThemedText
                  key={item.id}
                  color={idx === safeIdx ? 'claude' : 'text'}
                  bold={idx === safeIdx}
                  wrap="truncate-end"
                >
                  {idx === safeIdx ? '❯ ' : '  '}
                  {item.displayText}
                </ThemedText>
              )
            })}
            {hiddenBelow > 0 ? (
              <ThemedText dimColor>
                {'  '}
                {FIGURES.arrowDown} {hiddenBelow} more below
              </ThemedText>
            ) : null}
          </Box>
        )}
        {previewLines && previewLines.length > 0 ? (
          <ThemedBox
            flexDirection="column"
            borderStyle="dashed"
            borderColor="subtle"
            borderLeft={false}
            borderRight={false}
            borderBottom={false}
            paddingTop={0}
          >
            <ThemedText dimColor italic>
              Preview: {focusedPath}
            </ThemedText>
            {previewLines.map((ln, i) => (
              <ThemedText key={i} dimColor wrap="truncate-end">
                {String(i + 1).padStart(2, ' ')} │ {ln}
              </ThemedText>
            ))}
          </ThemedBox>
        ) : null}
      </Box>
    </Dialog>
  )
}
