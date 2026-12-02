import { useState } from 'react'
import type { IdeSelectionEvent } from '../utilities/ide.js'

export function useIdeSelection(initial: IdeSelectionEvent | null = null) {
  const [selection, setSelection] = useState<IdeSelectionEvent | null>(initial)
  return { selection, setSelection }
}
