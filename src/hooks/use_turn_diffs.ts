import { useState } from 'react'

export type TurnDiffSummary = {
  filePath: string
  linesAdded: number
  linesRemoved: number
}

export function useTurnDiffs() {
  const [turnDiffs, setTurnDiffs] = useState<TurnDiffSummary[]>([])
  return { turnDiffs, setTurnDiffs }
}
