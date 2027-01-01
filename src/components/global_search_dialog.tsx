import { readdirSync, readFileSync, statSync } from 'fs'
import { join, relative } from 'path'
import React, { useMemo, useState } from 'react'
import { useTerminalSize } from '../hooks/use_terminal_size.js'
import { Box } from '../ink/components/box.js'
import { useInput } from '../ink/hooks/use_input.js'
import type { Message } from '../types/message.js'
import {
  extractMessageSearchText,
  findTranscriptMatches,
} from '../utilities/transcript_search.js'
import { Byline } from './design_system/byline.js'
import { Dialog } from './design_system/dialog.js'
import { KeyboardShortcutHint } from './design_system/keyboard_shortcut_hint.js'
import { ThemedText } from './design_system/themed_text.js'
import { TextInput } from './text_input.js'

export type WorkspaceLineMatch = {
  relPath: string
  line: number
  snippet: string
}

const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', '.next', 'coverage'])

function searchWorkspaceFilesSync(
  rootDir: string,
  rawQuery: string,
  maxMatches = 40,
): WorkspaceLineMatch[] {
  const q = rawQuery.trim().toLowerCase()
  if (!q || !rootDir) return []
  const matches: WorkspaceLineMatch[] = []
  let filesScanned = 0

  const visit = (dir: string) => {
    if (matches.length >= maxMatches || filesScanned >= 250) return
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const ent of entries) {
      if (matches.length >= maxMatches || filesScanned >= 250) return
      if (ent.isDirectory()) {
        if (!SKIP_DIRS.has(ent.name)) {
          visit(join(dir, ent.name))
        }
        continue
      }
      if (!ent.isFile()) continue
      const full = join(dir, ent.name)
      try {
        const st = statSync(full)
        if (st.size > 96 * 1024) continue
        filesScanned++
        const buf = readFileSync(full)
        if (buf.includes(0)) continue
        const lines = buf.toString('utf8').split(/\r?\n/)
        const rel = relative(rootDir, full) || ent.name
        for (let i = 0; i < lines.length; i++) {
          const ln = lines[i]!
          if (ln.toLowerCase().includes(q)) {
            matches.push({
              relPath: rel,
              line: i + 1,
              snippet: ln.trim().slice(0, 72),
            })
            if (matches.length >= maxMatches) return
          }
        }
      } catch {
        // skip unreadable file
      }
    }
  }

  visit(rootDir)
  return matches
}

export type GlobalSearchDialogProps = {
  messages: readonly Message[]
  cwd?: string
  defaultScope?: 'transcript' | 'workspace'
  onSelectMessageIndex: (index: number) => void
  onInsertFileRef?: (ref: string) => void
  onCancel: () => void
}

/**
 * `Ctrl+Shift+F` / `/` incremental search dialog across conversation transcript
 * and workspace files (`Tab` switches scope when `cwd` is provided).
 */
export function GlobalSearchDialog({
  messages,
  cwd,
  defaultScope = 'transcript',
  onSelectMessageIndex,
  onInsertFileRef,
  onCancel,
}: GlobalSearchDialogProps): React.ReactNode {
  const { rows } = useTerminalSize()
  const [scope, setScope] = useState<'transcript' | 'workspace'>(
    cwd && messages.length === 0 ? 'workspace' : defaultScope,
  )
  const [query, setQuery] = useState('')
  const [selectedIdx, setSelectedIdx] = useState(0)

  const matchIndices = useMemo(
    () => (scope === 'transcript' ? findTranscriptMatches(messages, query) : []),
    [messages, query, scope],
  )
  const fileMatches = useMemo(
    () =>
      scope === 'workspace' && cwd
        ? searchWorkspaceFilesSync(cwd, query)
        : [],
    [cwd, query, scope],
  )

  const totalItems =
    scope === 'transcript' ? matchIndices.length : fileMatches.length
  const pageSize = Math.max(4, Math.min(8, rows - 10))
  const safeIdx =
    totalItems === 0 ? 0 : Math.min(selectedIdx, totalItems - 1)
  const windowStart = Math.max(
    0,
    Math.min(
      safeIdx - Math.floor(pageSize / 2),
      Math.max(0, totalItems - pageSize),
    ),
  )
  const visibleMatches = matchIndices.slice(
    windowStart,
    windowStart + pageSize,
  )
  const visibleFiles = fileMatches.slice(windowStart, windowStart + pageSize)
  const visibleLen =
    scope === 'transcript' ? visibleMatches.length : visibleFiles.length
  const moreAbove = windowStart
  const moreBelow = Math.max(0, totalItems - (windowStart + visibleLen))

  useInput((_input, key, event) => {
    if (key.tab && cwd) {
      setScope(prev => (prev === 'transcript' ? 'workspace' : 'transcript'))
      setSelectedIdx(0)
      event.stopImmediatePropagation()
      return
    }
    if (totalItems === 0) return
    if (key.downArrow) {
      setSelectedIdx(prev => (prev + 1) % totalItems)
      event.stopImmediatePropagation()
    } else if (key.upArrow) {
      setSelectedIdx(prev => (prev - 1 + totalItems) % totalItems)
      event.stopImmediatePropagation()
    }
  })

  return (
    <Dialog
      title={
        scope === 'workspace' ? 'Search Workspace Files' : 'Search Transcript'
      }
      subtitle={
        cwd
          ? `Scope: ${scope === 'workspace' ? '[Workspace Files] · Transcript' : '[Transcript] · Workspace Files'}`
          : undefined
      }
      onCancel={onCancel}
      footer={
        <Byline>
          <KeyboardShortcutHint shortcut="↑/↓" action="navigate" />
          <KeyboardShortcutHint
            shortcut="Enter"
            action={scope === 'workspace' ? 'insert @file#Lline' : 'jump'}
          />
          {cwd ? (
            <KeyboardShortcutHint shortcut="Tab" action="switch scope" />
          ) : null}
          <KeyboardShortcutHint shortcut="Esc" action="cancel" />
        </Byline>
      }
    >
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="row" gap={1}>
          <ThemedText color="suggestion" bold>
            /
          </ThemedText>
          <TextInput
            value={query}
            onChange={next => {
              setQuery(next)
              setSelectedIdx(0)
            }}
            onSubmit={() => {
              if (scope === 'workspace') {
                const picked = fileMatches[safeIdx]
                if (picked && onInsertFileRef) {
                  onInsertFileRef(`@${picked.relPath}#L${picked.line}`)
                } else {
                  onCancel()
                }
                return
              }
              const target = matchIndices[safeIdx]
              if (target !== undefined) {
                onSelectMessageIndex(target)
              } else {
                onCancel()
              }
            }}
            placeholder={
              scope === 'workspace'
                ? 'Search workspace files…'
                : 'Search messages…'
            }
          />
        </Box>
        <ThemedText dimColor>
          {scope === 'workspace'
            ? query.trim()
              ? `${fileMatches.length} matching lines`
              : 'Type a query to search workspace files'
            : query.trim()
              ? `${matchIndices.length} matching messages`
              : `Searching across ${messages.length} messages`}
        </ThemedText>
        <Box flexDirection="column">
          {moreAbove > 0 ? (
            <ThemedText dimColor>↑ {moreAbove} more above</ThemedText>
          ) : null}
          {scope === 'workspace'
            ? visibleFiles.map((hit, listIdx) => {
                const focused = windowStart + listIdx === safeIdx
                return (
                  <ThemedText
                    key={`${hit.relPath}:${hit.line}:${listIdx}`}
                    color={focused ? 'claude' : undefined}
                    bold={focused}
                    dimColor={!focused}
                    wrap="truncate-end"
                  >
                    {focused ? '❯ ' : '  '}
                    {hit.relPath}:{hit.line} — {hit.snippet}
                  </ThemedText>
                )
              })
            : visibleMatches.map((idx, listIdx) => {
                const snippet = extractMessageSearchText(messages[idx]!)
                  .replace(/\s+/g, ' ')
                  .slice(0, 72)
                const focused = windowStart + listIdx === safeIdx
                return (
                  <ThemedText
                    key={idx}
                    color={focused ? 'claude' : undefined}
                    bold={focused}
                    dimColor={!focused}
                    wrap="truncate-end"
                  >
                    {focused ? '❯ ' : '  '}#{idx + 1}: {snippet}
                  </ThemedText>
                )
              })}
          {moreBelow > 0 ? (
            <ThemedText dimColor>↓ {moreBelow} more below</ThemedText>
          ) : null}
        </Box>
      </Box>
    </Dialog>
  )
}
