import React from 'react'
import { Text } from '../../ink/components/text.js'
import { formatShortcutHint } from '../../utilities/keyboard_shortcuts.js'

export type KeyboardShortcutHintProps = {
  shortcut: string
  action: string
  parens?: boolean
  bold?: boolean
}

export function KeyboardShortcutHint({
  shortcut,
  action,
  parens = false,
  bold = false,
}: KeyboardShortcutHintProps): React.ReactNode {
  const formatted = formatShortcutHint(shortcut)
  const cleanAction = action.startsWith('to ') ? action.slice(3) : action
  const inner = (
    <>
      <Text bold={bold}>{formatted}</Text> to {cleanAction}
    </>
  )
  return <Text dimColor>{parens ? <>({inner})</> : inner}</Text>
}
