import { useCallback, useState } from 'react'
import { useApp } from '../ink/hooks/use_app.js'
import { useKeybindings } from '../keybindings/use_keybinding.js'
import { DOUBLE_PRESS_TIMEOUT_MS, useDoublePress } from './use_double_press.js'
import type { ExitPromptState } from './use_exit_on_ctrl_cd.js'

export function useExitOnCtrlCDWithKeybindings(options?: {
  isActive?: boolean
  onExit?: () => void
  timeoutMs?: number
}): ExitPromptState {
  const { exit } = useApp()
  const [keyName, setKeyName] = useState<'Ctrl-C' | 'Ctrl-D' | null>(null)

  const doExit = useCallback(() => {
    if (options?.onExit) options.onExit()
    else exit()
  }, [options?.onExit, exit])

  const timeout = options?.timeoutMs ?? DOUBLE_PRESS_TIMEOUT_MS
  const ctrlCDoublePress = useDoublePress(doExit, undefined, timeout)
  const ctrlDDoublePress = useDoublePress(doExit, undefined, timeout)

  useKeybindings(
    {
      'app:interrupt': () => {
        setKeyName('Ctrl-C')
        ctrlCDoublePress.trigger()
      },
      'app:exit': () => {
        setKeyName('Ctrl-D')
        ctrlDDoublePress.trigger()
      },
    },
    { context: 'Global', isActive: options?.isActive ?? true },
  )

  const pending =
    keyName === 'Ctrl-C'
      ? ctrlCDoublePress.pending
      : keyName === 'Ctrl-D'
        ? ctrlDDoublePress.pending
        : false

  return {
    pending,
    keyName: pending ? (keyName as unknown as ExitPromptState['keyName']) : null,
  }
}
