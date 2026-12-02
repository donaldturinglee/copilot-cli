import type { TipDefinition } from './types.js'

export const BUILTIN_TIPS: readonly TipDefinition[] = [
  {
    id: 'shift_tab_plan',
    text: 'Press Shift+Tab to toggle Plan mode before making complex changes.',
    cooldownSessions: 3,
  },
  {
    id: 'ctrl_b_background',
    text: 'Press Ctrl+B while a shell command runs to move it to the background.',
    cooldownSessions: 5,
  },
  {
    id: 'rewind_checkpoint',
    text: 'Use /rewind or Esc+Esc to restore files and conversation to an earlier turn.',
    cooldownSessions: 5,
  },
  {
    id: 'ultraplan_cloud',
    text: 'Use /ultraplan to draft architectural plans asynchronously in a cloud session.',
    cooldownSessions: 8,
  },
]
