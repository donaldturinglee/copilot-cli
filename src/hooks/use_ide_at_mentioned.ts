import { useState } from 'react'
import type { IdeAtMentionEvent } from '../utilities/ide.js'

export function useIdeAtMentioned() {
  const [mention, setMention] = useState<IdeAtMentionEvent | null>(null)
  return { mention, setMention }
}
