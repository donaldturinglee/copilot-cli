import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
} from 'react'
import { ActiveTextInputContext } from '../../hooks/use_text_input.js'
import type { InputEvent } from '../../ink/events/input_event.js'
import type { Key } from '../../ink/events/keyboard_event.js'
import { useInput } from '../../ink/hooks/use_input.js'

export function useSelectInput(options: {
  value: string
  onChange: (next: string) => void
  onSubmit?: (value: string) => void
  isActive?: boolean
}): { cursorOffset: number } {
  const { value, onChange, onSubmit, isActive = true } = options
  const activeTextInputCtx = useContext(ActiveTextInputContext)
  const [cursorOffset, setCursorOffset] = useState(value.length)

  useEffect(() => {
    setCursorOffset(prev => Math.min(prev, value.length))
  }, [value.length])

  useLayoutEffect(() => {
    if (!isActive || !activeTextInputCtx) return
    return activeTextInputCtx.register()
  }, [activeTextInputCtx, isActive])

  useInput(
    useCallback(
      (input: string, key: Key, event: InputEvent) => {
        if (event.immediatePropagationStopped) return
        const pos = Math.max(0, Math.min(cursorOffset, value.length))

        if (key.return) {
          onSubmit?.(value)
          event.stopImmediatePropagation()
          return
        }
        if (key.leftArrow) {
          setCursorOffset(Math.max(0, pos - 1))
          event.stopImmediatePropagation()
          return
        }
        if (key.rightArrow) {
          setCursorOffset(Math.min(value.length, pos + 1))
          event.stopImmediatePropagation()
          return
        }
        if (key.home || (key.ctrl && input.toLowerCase() === 'a')) {
          setCursorOffset(0)
          event.stopImmediatePropagation()
          return
        }
        if (key.end || (key.ctrl && input.toLowerCase() === 'e')) {
          setCursorOffset(value.length)
          event.stopImmediatePropagation()
          return
        }
        if (key.ctrl && input.toLowerCase() === 'u') {
          onChange(value.slice(pos))
          setCursorOffset(0)
          event.stopImmediatePropagation()
          return
        }
        if (key.ctrl && input.toLowerCase() === 'w') {
          const before = value.slice(0, pos).replace(/\S+\s*$/, '')
          onChange(before + value.slice(pos))
          setCursorOffset(before.length)
          event.stopImmediatePropagation()
          return
        }
        if (key.backspace || key.delete) {
          if (pos > 0) {
            const next = value.slice(0, pos - 1) + value.slice(pos)
            onChange(next)
            setCursorOffset(pos - 1)
          }
          event.stopImmediatePropagation()
          return
        }
        if (key.isPasted) {
          const clean = input
            .replace(/[\r\n\t]+/g, ' ')
            .replace(/[\x00-\x1f\x7f]/g, '')
          if (clean.length > 0) {
            const next = value.slice(0, pos) + clean + value.slice(pos)
            onChange(next)
            setCursorOffset(pos + clean.length)
          }
          event.stopImmediatePropagation()
          return
        }
        if (key.escape || key.tab || key.upArrow || key.downArrow) {
          return
        }
        if (
          !key.ctrl &&
          !key.meta &&
          !key.super &&
          input.length > 0 &&
          !/[\x00-\x1f\x7f]/.test(input)
        ) {
          const next = value.slice(0, pos) + input + value.slice(pos)
          onChange(next)
          setCursorOffset(pos + input.length)
          event.stopImmediatePropagation()
        }
      },
      [cursorOffset, value, onChange, onSubmit],
    ),
    { isActive },
  )

  return { cursorOffset: Math.max(0, Math.min(cursorOffset, value.length)) }
}
