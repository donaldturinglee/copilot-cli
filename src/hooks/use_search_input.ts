import { useCallback, useContext, useEffect, useState } from 'react'
import type { InputEvent } from '../ink/events/input_event.js'
import type { Key } from '../ink/events/keyboard_event.js'
import { useInput } from '../ink/hooks/use_input.js'
import { Cursor } from '../utilities/cursor.js'
import { ActiveTextInputContext } from './use_text_input.js'

export type UseSearchInputOptions = {
  isActive?: boolean
  initialQuery?: string
  onChange?: (query: string) => void
  onSubmit?: (query: string) => void
  onCancel?: () => void
}

export type UseSearchInputResult = {
  query: string
  cursorOffset: number
  setQuery: (value: string) => void
  clear: () => void
}

/**
 * Interactive search box input hook backed by grapheme-aware `Cursor`.
 */
export function useSearchInput(
  options: UseSearchInputOptions = {},
): UseSearchInputResult {
  const { isActive = true, initialQuery = '', onChange, onSubmit, onCancel } =
    options
  const [cursor, setCursor] = useState<Cursor>(() =>
    Cursor.fromText(initialQuery),
  )

  const textInputRegistry = useContext(ActiveTextInputContext)
  useEffect(() => {
    if (!isActive || !textInputRegistry) return
    return textInputRegistry.register()
  }, [isActive, textInputRegistry])

  const applyCursor = useCallback(
    (next: Cursor) => {
      setCursor(next)
      if (next.text !== cursor.text) {
        onChange?.(next.text)
      }
    },
    [cursor.text, onChange],
  )

  const setQuery = useCallback(
    (value: string) => {
      const next = Cursor.fromText(value)
      setCursor(next)
      onChange?.(value)
    },
    [onChange],
  )

  const clear = useCallback(() => {
    setQuery('')
  }, [setQuery])

  useInput(
    useCallback(
      (input: string, key: Key, event: InputEvent) => {
        if (event.immediatePropagationStopped) return
        if (key.escape) {
          onCancel?.()
          event.stopImmediatePropagation()
          return
        }
        if (key.return) {
          onSubmit?.(cursor.text)
          return
        }
        if (key.leftArrow) {
          applyCursor(cursor.left())
          event.stopImmediatePropagation()
          return
        }
        if (key.rightArrow) {
          applyCursor(cursor.right())
          event.stopImmediatePropagation()
          return
        }
        if (key.home || (key.ctrl && input === 'a')) {
          applyCursor(cursor.startOfLine())
          event.stopImmediatePropagation()
          return
        }
        if (key.end || (key.ctrl && input === 'e')) {
          applyCursor(cursor.endOfLine())
          event.stopImmediatePropagation()
          return
        }
        if (key.ctrl && input === 'u') {
          applyCursor(cursor.deleteToLineStart())
          event.stopImmediatePropagation()
          return
        }
        if (key.ctrl && input === 'w') {
          applyCursor(cursor.deleteWordBefore())
          event.stopImmediatePropagation()
          return
        }
        if (key.backspace) {
          applyCursor(cursor.backspace())
          event.stopImmediatePropagation()
          return
        }
        if (key.delete) {
          applyCursor(cursor.del())
          event.stopImmediatePropagation()
          return
        }
        if (
          !key.ctrl &&
          !key.meta &&
          !key.super &&
          input.length > 0 &&
          !/[\x00-\x1f\x7f]/.test(input)
        ) {
          applyCursor(cursor.insert(input))
          event.stopImmediatePropagation()
        }
      },
      [cursor, applyCursor, onCancel, onSubmit],
    ),
    { isActive },
  )

  return {
    query: cursor.text,
    cursorOffset: cursor.offset,
    setQuery,
    clear,
  }
}
