import React, { createContext, useContext } from 'react'
import { useShortcutDisplay } from '../keybindings/use_shortcut_display.js'
import { KeyboardShortcutHint } from './design_system/keyboard_shortcut_hint.js'
import { ThemedText } from './design_system/themed_text.js'

export const SubAgentContext = createContext<boolean>(false)

export type CtrlOToExpandProps = {
  isExpanded?: boolean
  hiddenCount?: number
}

export function CtrlOToExpand({
  isExpanded = false,
  hiddenCount,
}: CtrlOToExpandProps): React.ReactNode {
  const isInsideSubAgent = useContext(SubAgentContext)
  const shortcut = useShortcutDisplay(
    'app:toggleTranscript',
    'Global',
    'ctrl+o',
  )
  if (isInsideSubAgent) {
    return null
  }
  if (isExpanded) {
    return (
      <ThemedText dimColor>
        Showing full transcript ·{' '}
        <KeyboardShortcutHint shortcut={shortcut} action="collapse" />
      </ThemedText>
    )
  }
  if (hiddenCount !== undefined && hiddenCount > 0) {
    return (
      <ThemedText dimColor>
        … {hiddenCount} collapsed {hiddenCount === 1 ? 'item' : 'items'}{' '}
        <KeyboardShortcutHint shortcut={shortcut} action="expand" parens />
      </ThemedText>
    )
  }
  return <KeyboardShortcutHint shortcut={shortcut} action="expand" parens />
}
