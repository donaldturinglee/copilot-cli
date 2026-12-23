import React, { useMemo } from 'react'
import { Box } from '../../ink/components/box.js'
import { ThemedText } from '../design_system/themed_text.js'

export type ParsedDiffLine = {
  kind: 'meta' | 'hunk' | 'add' | 'remove' | 'context'
  raw: string
  oldLineNumber?: number
  newLineNumber?: number
}

const HUNK_HEADER_REGEX = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/

function isDiffMetadataLine(line: string, seenHunk: boolean): boolean {
  if (!seenHunk) {
    if (
      line.startsWith('index ') ||
      line.startsWith('--- ') ||
      line.startsWith('+++ ') ||
      line.startsWith('new file mode ') ||
      line.startsWith('deleted file mode ') ||
      line.startsWith('old mode ') ||
      line.startsWith('new mode ') ||
      line.startsWith('similarity index ') ||
      line.startsWith('dissimilarity index ') ||
      line.startsWith('rename from ') ||
      line.startsWith('rename to ') ||
      line.startsWith('Binary files ')
    ) {
      return true
    }
  }
  return line.startsWith('\\ No newline at end of file')
}

/**
 * Parses unified diff lines into structured entries with old/new line numbers.
 */
export function parseUnifiedDiffLines(
  diffLines: readonly string[],
): ParsedDiffLine[] {
  const result: ParsedDiffLine[] = []
  let oldLine = 1
  let newLine = 1
  let seenHunk = false

  for (const line of diffLines) {
    const hunkMatch = HUNK_HEADER_REGEX.exec(line)
    if (hunkMatch) {
      seenHunk = true
      oldLine = Number.parseInt(hunkMatch[1] ?? '1', 10) || 1
      newLine = Number.parseInt(hunkMatch[2] ?? '1', 10) || 1
      result.push({
        kind: 'hunk',
        raw: line,
      })
      continue
    }

    if (isDiffMetadataLine(line, seenHunk)) {
      result.push({
        kind: 'meta',
        raw: line,
      })
      continue
    }

    if (line.startsWith('+') && !line.startsWith('+++ ')) {
      result.push({
        kind: 'add',
        raw: line,
        newLineNumber: newLine++,
      })
      continue
    }

    if (line.startsWith('-') && !line.startsWith('--- ')) {
      result.push({
        kind: 'remove',
        raw: line,
        oldLineNumber: oldLine++,
      })
      continue
    }

    result.push({
      kind: 'context',
      raw: line,
      oldLineNumber: oldLine++,
      newLineNumber: newLine++,
    })
  }

  return result
}

/**
 * Returns 0-based line indices of all `@@ ... @@` hunk headers in `diffLines`.
 */
export function findHunkLineOffsets(diffLines: readonly string[]): number[] {
  const offsets: number[] = []
  for (let i = 0; i < diffLines.length; i++) {
    const line = diffLines[i]
    if (line && HUNK_HEADER_REGEX.test(line)) {
      offsets.push(i)
    }
  }
  return offsets
}

function formatGutterNumber(num?: number): string {
  return num !== undefined ? String(num).padStart(4, ' ') : '    '
}

export type DiffDetailViewProps = {
  filePath: string
  diffLines: readonly string[]
  scrollOffset?: number
  maxVisibleLines?: number
  width?: number
}

export function DiffDetailView({
  filePath,
  diffLines,
  scrollOffset = 0,
  maxVisibleLines = 18,
  width,
}: DiffDetailViewProps): React.ReactNode {
  const parsed = useMemo(() => parseUnifiedDiffLines(diffLines), [diffLines])
  const maxStart = Math.max(0, parsed.length - maxVisibleLines)
  const clampedStart = Math.max(0, Math.min(scrollOffset, maxStart))
  const visible = parsed.slice(clampedStart, clampedStart + maxVisibleLines)

  return (
    <Box flexDirection="column" flexGrow={1} width={width}>
      <Box flexDirection="row" justifyContent="space-between">
        <ThemedText bold color="claude">
          {filePath}
        </ThemedText>
        {parsed.length > 0 ? (
          <ThemedText dimColor>
            Lines {clampedStart + 1}–{clampedStart + visible.length}/
            {parsed.length}
          </ThemedText>
        ) : null}
      </Box>

      {visible.length === 0 ? (
        <ThemedText dimColor>(binary or empty diff)</ThemedText>
      ) : (
        <Box flexDirection="column">
          {visible.map((entry, idx) => {
            const lineKey = `${clampedStart + idx}:${entry.kind}`
            if (entry.kind === 'hunk') {
              return (
                <ThemedText
                  key={lineKey}
                  bold
                  color="suggestion"
                  wrap="truncate-end"
                >
                  {entry.raw}
                </ThemedText>
              )
            }
            if (entry.kind === 'meta') {
              return (
                <ThemedText key={lineKey} dimColor wrap="truncate-end">
                  {entry.raw}
                </ThemedText>
              )
            }

            const gutter = `${formatGutterNumber(entry.oldLineNumber)} ${formatGutterNumber(entry.newLineNumber)} │ `
            const lineColor =
              entry.kind === 'add'
                ? 'success'
                : entry.kind === 'remove'
                  ? 'error'
                  : 'text'

            return (
              <Box key={lineKey} flexDirection="row">
                <ThemedText dimColor>{gutter}</ThemedText>
                <ThemedText color={lineColor} wrap="truncate-end">
                  {entry.raw}
                </ThemedText>
              </Box>
            )
          })}
        </Box>
      )}
    </Box>
  )
}
