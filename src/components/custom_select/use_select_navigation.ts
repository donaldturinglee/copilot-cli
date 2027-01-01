import { useCallback } from 'react'
import type { InputEvent } from '../../ink/events/input_event.js'
import type { Key } from '../../ink/events/keyboard_event.js'
import { useInput } from '../../ink/hooks/use_input.js'

export type SelectNavigationCallbacks = {
  onNext: () => void
  onPrevious: () => void
  onAccept: () => void
  onNumberSelect?: (zeroBasedIndex: number) => boolean
  onToggle?: () => void
  onCancel?: () => void
  isDisabled?: boolean
  isInputFocused?: boolean
}

export function useSelectNavigation({
  onNext,
  onPrevious,
  onAccept,
  onNumberSelect,
  onToggle,
  onCancel,
  isDisabled = false,
  isInputFocused = false,
}: SelectNavigationCallbacks): void {
  useInput(
    useCallback(
      (input: string, key: Key, event: InputEvent) => {
        if (event.immediatePropagationStopped) return
        if (
          key.downArrow ||
          (key.ctrl && input === 'n') ||
          (!isInputFocused && input === 'j')
        ) {
          onNext()
          event.stopImmediatePropagation()
          return
        }
        if (
          key.upArrow ||
          (key.ctrl && input === 'p') ||
          (!isInputFocused && input === 'k')
        ) {
          onPrevious()
          event.stopImmediatePropagation()
          return
        }
        if (!isInputFocused && input === ' ' && onToggle) {
          onToggle()
          event.stopImmediatePropagation()
          return
        }
        if (
          !isInputFocused &&
          onNumberSelect &&
          !key.ctrl &&
          !key.meta &&
          /^[1-9]$/.test(input)
        ) {
          const idx = Number.parseInt(input, 10) - 1
          if (onNumberSelect(idx)) {
            event.stopImmediatePropagation()
            return
          }
        }
        if (!isInputFocused && key.return) {
          onAccept()
          event.stopImmediatePropagation()
          return
        }
        if (key.escape && onCancel) {
          onCancel()
          event.stopImmediatePropagation()
        }
      },
      [
        onNext,
        onPrevious,
        onAccept,
        onNumberSelect,
        onToggle,
        onCancel,
        isInputFocused,
      ],
    ),
    { isActive: !isDisabled },
  )
}
