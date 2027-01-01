import { execFileSync } from 'child_process'
import { readFileSync, statSync } from 'fs'
import { join } from 'path'
import React, { useCallback, useMemo, useState } from 'react'
import { useTerminalSize } from '../../hooks/use_terminal_size.js'
import { Box } from '../../ink/components/box.js'
import { useInput } from '../../ink/hooks/use_input.js'
import { useKeybindings } from '../../keybindings/use_keybinding.js'
import { getCwd } from '../../utilities/cwd.js'
import { gitExe } from '../../utilities/git.js'
import { Dialog } from '../design_system/dialog.js'
import { ThemedText } from '../design_system/themed_text.js'
import { DiffDetailView, findHunkLineOffsets } from './diff_detail_view.js'
import {
  type DiffChangeStatus,
  DiffFileList,
} from './diff_file_list.js'

export type DiffMode = 'unstaged' | 'staged'

export type DiffFileEntry = {
  filePath: string
  diffLines: string[]
  status?: DiffChangeStatus
  added?: number
  removed?: number
}

export type DiffDialogProps = {
  files?: readonly DiffFileEntry[]
  stagedFiles?: readonly DiffFileEntry[]
  initialMode?: DiffMode
  maxVisibleLines?: number
  cwd?: string
  onClose: () => void
}

/**
 * Computes change status (`M` / `A` / `D` / `R`) and `+added / -removed` line
 * counts from raw unified diff lines.
 */
export function summarizeDiffLines(diffLines: readonly string[]): {
  status: DiffChangeStatus
  added: number
  removed: number
} {
  let status: DiffChangeStatus = 'M'
  let added = 0
  let removed = 0

  for (const line of diffLines) {
    if (line.startsWith('new file mode ') || line === '--- /dev/null') {
      status = 'A'
      continue
    }
    if (line.startsWith('deleted file mode ') || line === '+++ /dev/null') {
      status = 'D'
      continue
    }
    if (line.startsWith('rename from ') || line.startsWith('rename to ')) {
      status = 'R'
      continue
    }
    if (line.startsWith('+') && !line.startsWith('+++ ')) {
      added++
    } else if (line.startsWith('-') && !line.startsWith('--- ')) {
      removed++
    }
  }

  return { status, added, removed }
}

/**
 * Parses raw `git diff --no-color -M` output into structured `DiffFileEntry` items.
 */
export function parseGitDiffOutput(raw: string): DiffFileEntry[] {
  if (!raw.trim()) return []
  const chunks = raw.split(/^diff --git /m).filter(Boolean)

  return chunks.map(chunk => {
    const rawLines = chunk.split(/\r?\n/)
    if (rawLines[rawLines.length - 1] === '') {
      rawLines.pop()
    }
    const header = rawLines[0] ?? 'unknown'
    const bodyLines = rawLines.slice(1)

    let filePath: string | undefined
    for (const line of bodyLines) {
      if (line.startsWith('rename to ')) {
        filePath = line.slice('rename to '.length).trim()
        break
      }
      if (line.startsWith('+++ b/')) {
        filePath = line.slice('+++ b/'.length).trim()
        break
      }
    }
    if (!filePath) {
      const bMatch = /\sb\/(.+)$/.exec(header) ?? /^a\/(.+?)\s/.exec(header)
      filePath = bMatch?.[1] ?? header
    }

    const summary = summarizeDiffLines(bodyLines)
    return {
      filePath,
      diffLines: bodyLines,
      status: summary.status,
      added: summary.added,
      removed: summary.removed,
    }
  })
}

/**
 * Executes `git diff` (unstaged or `--cached` staged) in `cwd` and returns
 * parsed `DiffFileEntry` items.
 */
export function loadGitDiffFiles(
  cwd: string,
  mode: DiffMode = 'unstaged',
): DiffFileEntry[] {
  try {
    const args =
      mode === 'staged'
        ? ['--no-optional-locks', 'diff', '--cached', '--no-color', '-M']
        : ['--no-optional-locks', 'diff', '--no-color', '-M']
    const raw = execFileSync(gitExe(), args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    const entries = parseGitDiffOutput(raw)

    if (mode === 'unstaged') {
      const seen = new Set(entries.map(e => e.filePath))
      try {
        const untrackedRaw = execFileSync(
          gitExe(),
          ['--no-optional-locks', 'ls-files', '--others', '--exclude-standard'],
          {
            cwd,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'ignore'],
          },
        )
        const untrackedPaths = untrackedRaw
          .split('\n')
          .map(l => l.trim())
          .filter(Boolean)
          .slice(0, 40)
        for (const relPath of untrackedPaths) {
          if (seen.has(relPath)) continue
          try {
            const full = join(cwd, relPath)
            const st = statSync(full)
            if (!st.isFile() || st.size > 128 * 1024) continue
            const buf = readFileSync(full)
            if (buf.includes(0)) continue // skip binary files
            const text = buf.toString('utf8').replace(/\r\n/g, '\n')
            const rawLines = text.split('\n')
            const bodyLines =
              rawLines.length > 1 && rawLines[rawLines.length - 1] === ''
                ? rawLines.slice(0, -1)
                : rawLines
            entries.push({
              filePath: relPath,
              status: 'A',
              added: bodyLines.length,
              removed: 0,
              diffLines: [
                `@@ -0,0 +1,${bodyLines.length} @@`,
                ...bodyLines.map(l => `+${l}`),
              ],
            })
          } catch {
            // skip unreadable untracked file
          }
        }
      } catch {
        // ignore untracked query errors
      }
    }

    return entries
  } catch {
    return []
  }
}

function enrichFileEntry(entry: DiffFileEntry): Required<DiffFileEntry> {
  if (
    entry.status !== undefined &&
    entry.added !== undefined &&
    entry.removed !== undefined
  ) {
    return {
      filePath: entry.filePath,
      diffLines: entry.diffLines,
      status: entry.status,
      added: entry.added,
      removed: entry.removed,
    }
  }
  const computed = summarizeDiffLines(entry.diffLines)
  return {
    filePath: entry.filePath,
    diffLines: entry.diffLines,
    status: entry.status ?? computed.status,
    added: entry.added ?? computed.added,
    removed: entry.removed ?? computed.removed,
  }
}

export function DiffDialog({
  files,
  stagedFiles,
  initialMode = 'unstaged',
  maxVisibleLines: propMaxVisibleLines,
  cwd,
  onClose,
}: DiffDialogProps): React.ReactNode {
  const { columns, rows } = useTerminalSize()
  const isStacked = columns < 72
  const maxVisibleLines =
    propMaxVisibleLines ??
    Math.max(5, Math.min(18, rows - (isStacked ? 12 : 8)))
  const [mode, setMode] = useState<DiffMode>(initialMode)
  const [selectedIdx, setSelectedIdx] = useState(0)
  const [scrollOffset, setScrollOffset] = useState(0)

  const resolvedCwd = cwd ?? getCwd()

  const entries = useMemo(() => {
    const rawEntries =
      mode === 'staged'
        ? (stagedFiles ?? loadGitDiffFiles(resolvedCwd, 'staged'))
        : (files ?? loadGitDiffFiles(resolvedCwd, 'unstaged'))
    return rawEntries.map(enrichFileEntry)
  }, [files, stagedFiles, mode, resolvedCwd])

  const clampedIdx =
    entries.length === 0
      ? 0
      : Math.max(0, Math.min(selectedIdx, entries.length - 1))
  const current = entries[clampedIdx]

  const totals = useMemo(() => {
    let added = 0
    let removed = 0
    for (const item of entries) {
      added += item.added
      removed += item.removed
    }
    return { added, removed }
  }, [entries])

  const maxScroll = Math.max(
    0,
    (current?.diffLines.length ?? 0) - maxVisibleLines,
  )

  const selectPreviousFile = useCallback(() => {
    setSelectedIdx(i => Math.max(0, i - 1))
    setScrollOffset(0)
  }, [])

  const selectNextFile = useCallback(() => {
    setSelectedIdx(i => Math.min(Math.max(0, entries.length - 1), i + 1))
    setScrollOffset(0)
  }, [entries.length])

  const jumpNextHunk = useCallback(() => {
    if (!current) return
    const hunks = findHunkLineOffsets(current.diffLines)
    const nextHunk = hunks.find(offset => offset > scrollOffset)
    if (nextHunk !== undefined) {
      setScrollOffset(Math.min(maxScroll, nextHunk))
    } else {
      setScrollOffset(s => Math.min(maxScroll, s + 5))
    }
  }, [current, maxScroll, scrollOffset])

  const jumpPreviousHunk = useCallback(() => {
    if (!current) return
    const hunks = findHunkLineOffsets(current.diffLines)
    let prevHunk: number | undefined
    for (const offset of hunks) {
      if (offset < scrollOffset) {
        prevHunk = offset
      }
    }
    if (prevHunk !== undefined) {
      setScrollOffset(Math.max(0, prevHunk))
    } else {
      setScrollOffset(s => Math.max(0, s - 5))
    }
  }, [current, scrollOffset])

  useKeybindings(
    {
      'diff:previousFile': selectPreviousFile,
      'diff:nextFile': selectNextFile,
      'diff:previousHunk': jumpPreviousHunk,
      'diff:nextHunk': jumpNextHunk,
      'diff:close': onClose,
    },
    { context: 'DiffDialog' },
  )

  useInput((input, key, event) => {
    if (key.escape || input === 'q') {
      onClose()
      event.stopImmediatePropagation()
      return
    }
    if (input === 's') {
      setMode(prev => (prev === 'unstaged' ? 'staged' : 'unstaged'))
      setSelectedIdx(0)
      setScrollOffset(0)
      event.stopImmediatePropagation()
      return
    }
    if (key.upArrow) {
      selectPreviousFile()
      event.stopImmediatePropagation()
      return
    }
    if (key.downArrow) {
      selectNextFile()
      event.stopImmediatePropagation()
      return
    }
    if (key.rightArrow || input === 'n' || input === ']') {
      jumpNextHunk()
      event.stopImmediatePropagation()
      return
    }
    if (key.leftArrow || input === 'p' || input === '[') {
      jumpPreviousHunk()
      event.stopImmediatePropagation()
      return
    }
    if (key.pageDown || (key.ctrl && input === 'd')) {
      setScrollOffset(s =>
        Math.min(maxScroll, s + Math.max(1, Math.floor(maxVisibleLines / 2))),
      )
      event.stopImmediatePropagation()
      return
    }
    if (key.pageUp || (key.ctrl && input === 'u')) {
      setScrollOffset(s =>
        Math.max(0, s - Math.max(1, Math.floor(maxVisibleLines / 2))),
      )
      event.stopImmediatePropagation()
      return
    }
    if (input === 'j') {
      setScrollOffset(s => Math.min(maxScroll, s + 1))
      event.stopImmediatePropagation()
      return
    }
    if (input === 'k') {
      setScrollOffset(s => Math.max(0, s - 1))
      event.stopImmediatePropagation()
    }
  })

  const innerWidth = Math.max(36, columns - 4)
  const listWidth = isStacked
    ? innerWidth
    : Math.max(20, Math.min(36, Math.floor(innerWidth * 0.32)))
  const detailWidth = isStacked
    ? innerWidth
    : Math.max(24, innerWidth - listWidth - 2)
  const modeLabel = mode === 'staged' ? 'Staged' : 'Unstaged'

  return (
    <Dialog
      title={`Git Diff Viewer (/diff) — [${modeLabel}]`}
      subtitle="Up/Down files · j/k or PgUp/PgDn scroll · Left/Right hunks · s toggle staged"
      overlayId="diff-dialog"
      footer={
        <Box
          flexDirection="row"
          flexWrap="wrap"
          justifyContent="space-between"
          gap={2}
        >
          <Box flexDirection="row" gap={2}>
            <ThemedText bold color="suggestion">
              Mode: {modeLabel}
            </ThemedText>
            <ThemedText dimColor>
              {entries.length} {entries.length === 1 ? 'file' : 'files'}
            </ThemedText>
            <ThemedText color="success">+{totals.added}</ThemedText>
            <ThemedText color="error">-{totals.removed}</ThemedText>
          </Box>
          <ThemedText dimColor>s: switch staged/unstaged · Esc: close</ThemedText>
        </Box>
      }
    >
      {entries.length === 0 ? (
        <ThemedText dimColor>
          {mode === 'staged'
            ? 'No staged changes in index.'
            : 'No unstaged working tree changes.'}
        </ThemedText>
      ) : (
        <Box
          flexDirection={isStacked ? 'column' : 'row'}
          gap={isStacked ? 1 : 2}
        >
          <DiffFileList
            files={entries}
            selectedIndex={clampedIdx}
            width={listWidth}
            maxVisibleFiles={isStacked ? Math.min(5, maxVisibleLines) : maxVisibleLines}
          />
          <DiffDetailView
            filePath={current?.filePath ?? ''}
            diffLines={current?.diffLines ?? []}
            scrollOffset={scrollOffset}
            maxVisibleLines={maxVisibleLines}
            width={detailWidth}
          />
        </Box>
      )}
    </Dialog>
  )
}
