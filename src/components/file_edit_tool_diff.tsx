import { existsSync, readFileSync, statSync } from 'fs'
import { structuredPatch, type StructuredPatchHunk } from 'diff'
import React, { memo, useMemo } from 'react'
import { expandPath } from '../utilities/path.js'
import { StructuredDiffList } from './structured_diff_list.js'

const MAX_CONTEXT_SCAN_BYTES = 256 * 1024

function findOldStringLineOffset(filePath: string, oldString: string): number {
  if (!oldString || !filePath || filePath === '(unknown file)') return 0
  try {
    const resolved = expandPath(filePath)
    if (!existsSync(resolved)) return 0
    const st = statSync(resolved)
    if (!st.isFile() || st.size > MAX_CONTEXT_SCAN_BYTES) return 0
    const content = readFileSync(resolved, 'utf8').replace(/\r\n/g, '\n')
    const normalizedOld = oldString.replace(/\r\n/g, '\n')
    const pos = content.indexOf(normalizedOld)
    if (pos <= 0) return 0
    let newlines = 0
    for (let i = 0; i < pos; i++) {
      if (content.charCodeAt(i) === 10) newlines++
    }
    return newlines
  } catch {
    return 0
  }
}

export type FileEditToolDiffProps = {
  filePath: string
  oldString: string
  newString: string
  structuredPatch?: readonly StructuredPatchHunk[]
  width?: number
  dim?: boolean
}

export function computeFileEditHunks(
  filePath: string,
  oldString: string,
  newString: string,
  providedPatch?: readonly StructuredPatchHunk[],
): readonly StructuredPatchHunk[] {
  if (providedPatch && providedPatch.length > 0) {
    return providedPatch
  }
  const patch = structuredPatch(
    filePath,
    filePath,
    oldString,
    newString,
    '',
    '',
    { context: 3 },
  )
  const lineOffset = findOldStringLineOffset(filePath, oldString)
  if (lineOffset > 0) {
    return patch.hunks.map(h => ({
      ...h,
      oldStart: h.oldStart + lineOffset,
      newStart: h.newStart + lineOffset,
    }))
  }
  return patch.hunks
}

export function countHunkLineChanges(
  hunks: readonly StructuredPatchHunk[],
): { added: number; removed: number } {
  let added = 0
  let removed = 0
  for (const hunk of hunks) {
    for (const line of hunk.lines) {
      if (line.startsWith('+')) added++
      else if (line.startsWith('-')) removed++
    }
  }
  return { added, removed }
}

export const FileEditToolDiff = memo(function FileEditToolDiff({
  filePath,
  oldString,
  newString,
  structuredPatch: providedPatch,
  width = 76,
  dim = false,
}: FileEditToolDiffProps): React.ReactNode {
  const hunks = useMemo(
    () => computeFileEditHunks(filePath, oldString, newString, providedPatch),
    [filePath, oldString, newString, providedPatch],
  )

  if (hunks.length === 0) return null

  const firstLine = (oldString.split('\n')[0] ?? newString.split('\n')[0]) || null

  return (
    <StructuredDiffList
      hunks={hunks}
      filePath={filePath}
      firstLine={firstLine}
      width={Math.max(20, width - 6)}
      dim={dim}
    />
  )
})
