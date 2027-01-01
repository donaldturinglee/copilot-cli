import React from 'react'
import { Box } from '../ink/components/box.js'
import { stringWidth } from '../ink/string_width.js'
import { ThemedText } from './design_system/themed_text.js'

export type TableAlign = 'left' | 'center' | 'right' | null

export type MarkdownTableProps = {
  headers: string[]
  rows: string[][]
  align?: TableAlign[]
  maxWidth?: number
}

const SAFETY_MARGIN = 4

function wrapWordSegment(word: string, width: number): string[] {
  if (stringWidth(word) <= width) return [word]
  const chunks: string[] = []
  let cur = ''
  let curW = 0
  for (const ch of word) {
    const chW = Math.max(1, stringWidth(ch))
    if (curW + chW > width && cur.length > 0) {
      chunks.push(cur)
      cur = ch
      curW = chW
    } else {
      cur += ch
      curW += chW
    }
  }
  if (cur.length > 0) chunks.push(cur)
  return chunks
}

function wrapCellLines(text: string, maxCols: number): string[] {
  const clean = text.trim()
  if (!clean) return ['']
  const width = Math.max(1, maxCols)
  if (stringWidth(clean) <= width) return [clean]

  const words = clean.split(/\s+/)
  const out: string[] = []
  let current = ''
  let currentWidth = 0

  for (const word of words) {
    const wordW = stringWidth(word)
    if (current.length === 0) {
      if (wordW <= width) {
        current = word
        currentWidth = wordW
      } else {
        const pieces = wrapWordSegment(word, width)
        for (let i = 0; i < pieces.length - 1; i++) {
          out.push(pieces[i]!)
        }
        current = pieces[pieces.length - 1] ?? ''
        currentWidth = stringWidth(current)
      }
      continue
    }

    if (currentWidth + 1 + wordW <= width) {
      current += ` ${word}`
      currentWidth += 1 + wordW
    } else {
      out.push(current)
      if (wordW <= width) {
        current = word
        currentWidth = wordW
      } else {
        const pieces = wrapWordSegment(word, width)
        for (let i = 0; i < pieces.length - 1; i++) {
          out.push(pieces[i]!)
        }
        current = pieces[pieces.length - 1] ?? ''
        currentWidth = stringWidth(current)
      }
    }
  }

  if (current.length > 0) out.push(current)
  return out
}

function padAlignedLine(text: string, width: number, align: TableAlign): string {
  const w = stringWidth(text)
  const diff = Math.max(0, width - w)
  if (align === 'right') return ' '.repeat(diff) + text
  if (align === 'center') {
    const left = Math.floor(diff / 2)
    return ' '.repeat(left) + text + ' '.repeat(diff - left)
  }
  return text + ' '.repeat(diff)
}

export function MarkdownTable({
  headers,
  rows,
  align = [],
  maxWidth = 80,
}: MarkdownTableProps): React.ReactNode {
  const colCount = Math.max(headers.length, ...rows.map(r => r.length))
  if (colCount === 0) return null

  const colWidths: number[] = new Array(colCount).fill(1)
  for (let c = 0; c < colCount; c++) {
    colWidths[c] = Math.max(colWidths[c]!, stringWidth(headers[c] ?? ''))
    for (const row of rows) {
      colWidths[c] = Math.max(colWidths[c]!, stringWidth(row[c] ?? ''))
    }
  }

  const overhead = colCount * 3 + 1
  const rawBudget = maxWidth - SAFETY_MARGIN - overhead

  // Narrow-terminal vertical card fallback (matching v1 MarkdownTable)
  if (colCount >= 3 && rawBudget < colCount * 5) {
    return (
      <Box flexDirection="column" gap={1}>
        {rows.map((row, rowIdx) => (
          <Box key={rowIdx} flexDirection="column">
            {rowIdx > 0 ? (
              <ThemedText color="subtle">
                {'─'.repeat(Math.max(12, Math.min(40, maxWidth - 4)))}
              </ThemedText>
            ) : null}
            {Array.from({ length: colCount }, (_, c) => {
              const headerLabel = (headers[c] ?? '').trim() || `Column ${c + 1}`
              const val = (row[c] ?? '').trim()
              return (
                <Box key={c} flexDirection="row" flexWrap="wrap">
                  <ThemedText bold>{headerLabel}: </ThemedText>
                  <ThemedText>{val}</ThemedText>
                </Box>
              )
            })}
          </Box>
        ))}
      </Box>
    )
  }

  const budget = Math.max(colCount * 3, rawBudget)
  const sum = colWidths.reduce((a, b) => a + b, 0)
  if (sum > budget) {
    const scale = budget / sum
    for (let c = 0; c < colCount; c++) {
      colWidths[c] = Math.max(3, Math.floor(colWidths[c]! * scale))
    }
  }

  const makeRule = (left: string, mid: string, right: string): string =>
    left + colWidths.map(w => '─'.repeat(w + 2)).join(mid) + right

  const renderMultiLineRow = (
    cells: string[],
    isHeader: boolean,
  ): string[] => {
    const wrappedPerCol = colWidths.map((w, c) =>
      wrapCellLines(cells[c] ?? '', w),
    )
    const lineCount = Math.max(1, ...wrappedPerCol.map(lines => lines.length))
    const renderedLines: string[] = []
    for (let lineIdx = 0; lineIdx < lineCount; lineIdx++) {
      const rowStr =
        '│' +
        colWidths
          .map((w, c) => {
            const cellLine = wrappedPerCol[c]?.[lineIdx] ?? ''
            const cellAlign = isHeader ? 'center' : (align[c] ?? 'left')
            return ' ' + padAlignedLine(cellLine, w, cellAlign) + ' '
          })
          .join('│') +
        '│'
      renderedLines.push(rowStr)
    }
    return renderedLines
  }

  return (
    <Box flexDirection="column">
      <ThemedText color="subtle">{makeRule('┌', '┬', '┐')}</ThemedText>
      {renderMultiLineRow(headers, true).map((line, i) => (
        <ThemedText key={`h-${i}`} bold>
          {line}
        </ThemedText>
      ))}
      <ThemedText color="subtle">{makeRule('├', '┼', '┤')}</ThemedText>
      {rows.map((row, rowIdx) => (
        <React.Fragment key={rowIdx}>
          {rowIdx > 0 ? (
            <ThemedText color="subtle">{makeRule('├', '┼', '┤')}</ThemedText>
          ) : null}
          {renderMultiLineRow(row, false).map((line, lineIdx) => (
            <ThemedText key={`r-${rowIdx}-${lineIdx}`}>{line}</ThemedText>
          ))}
        </React.Fragment>
      ))}
      <ThemedText color="subtle">{makeRule('└', '┴', '┘')}</ThemedText>
    </Box>
  )
}
