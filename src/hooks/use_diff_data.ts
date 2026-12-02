import { createPatch } from 'diff'
import { useMemo } from 'react'

export function useDiffData(
  filePath: string,
  beforeText: string,
  afterText: string,
): string {
  return useMemo(
    () => createPatch(filePath, beforeText, afterText),
    [filePath, beforeText, afterText],
  )
}
