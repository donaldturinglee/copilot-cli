import React, { useCallback } from 'react'
import { useDoublePress } from '../hooks/use_double_press.js'
import { Box } from '../ink/components/box.js'
import { Text } from '../ink/components/text.js'
import { useKeybinding } from '../keybindings/use_keybinding.js'
import { useShortcutDisplay } from '../keybindings/use_shortcut_display.js'
import {
  useOptionalAppStateStore,
  useOptionalAppState,
} from '../state/app_state.js'
import {
  backgroundAll,
  hasForegroundTasks,
} from '../tasks/local_shell_task/local_shell_task.js'
import { ConfigurableShortcutHint } from './configurable_shortcut_hint.js'

export type SessionBackgroundHintProps = {
  onBackgroundSession?: () => void
  isLoading: boolean
  requireDoublePress?: boolean
}

export function SessionBackgroundHint({
  onBackgroundSession,
  isLoading,
  requireDoublePress = process.platform === 'win32',
}: SessionBackgroundHintProps): React.ReactNode {
  const store = useOptionalAppStateStore()
  useOptionalAppState(s => s.tasks)

  const shortcutDisplay = useShortcutDisplay(
    'task:background',
    'Task',
    'ctrl+b',
  )

  const checkHasForeground = useCallback((): boolean => {
    if (!store) {
      return false
    }
    return hasForegroundTasks(store.getState())
  }, [store])

  const promoteForeground = useCallback((): void => {
    if (!store) {
      return
    }
    backgroundAll(
      () => store.getState(),
      updater => store.setState(updater),
    )
  }, [store])

  const confirmBackground = useCallback(() => {
    if (checkHasForeground()) {
      promoteForeground()
      return
    }
    onBackgroundSession?.()
  }, [checkHasForeground, onBackgroundSession, promoteForeground])

  const { pending, trigger } = useDoublePress(confirmBackground)

  const handleKeyAction = useCallback(() => {
    if (checkHasForeground()) {
      promoteForeground()
      return
    }
    if (!onBackgroundSession) {
      return
    }
    if (requireDoublePress) {
      trigger()
    } else {
      onBackgroundSession()
    }
  }, [
    checkHasForeground,
    onBackgroundSession,
    promoteForeground,
    requireDoublePress,
    trigger,
  ])

  const hasForeground = checkHasForeground()

  useKeybinding('task:background', handleKeyAction, {
    context: 'Task',
    isActive: isLoading && (Boolean(onBackgroundSession) || hasForeground),
  })

  if (!isLoading) {
    return null
  }

  if (!hasForeground && !onBackgroundSession) {
    return null
  }

  if (pending) {
    return (
      <Box>
        <Text dimColor>Press {shortcutDisplay} again to background</Text>
      </Box>
    )
  }

  return (
    <Box>
      <ConfigurableShortcutHint
        action="task:background"
        context="Task"
        fallback="ctrl+b"
        description="to run in background"
      />
    </Box>
  )
}
