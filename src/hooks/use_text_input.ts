import { createContext, useCallback, useContext, useEffect } from 'react'
import type { InputEvent } from '../ink/events/input_event.js'
import type { Key } from '../ink/events/keyboard_event.js'
import { useInput } from '../ink/hooks/use_input.js'
import { useOptionalKeybindingContext } from '../keybindings/keybinding_context.js'
import type { InputBufferController } from './use_input_buffer.js'

export type ActiveTextInputRegistry = {
  register: () => () => void
}

/**
 * Provided by `<Dialog>` so any descendant `useTextInput` (even when mounted
 * conditionally on a later step/tab) automatically suppresses single-letter
 * `Confirmation` shortcuts like `'n' -> confirm:no` while keeping `Esc` active.
 */
export const ActiveTextInputContext =
  createContext<ActiveTextInputRegistry | null>(null)

export type UseTextInputOptions = {
  controller: InputBufferController
  onChange: (value: string, cursor: number) => void
  onSubmit?: (value: string) => void
  onHistoryPrev?: () => void
  onHistoryNext?: () => void
  onExternalEditor?: () => void
  onImagePasteTrigger?: () => void
  multiline?: boolean
  isActive?: boolean
}

/**
 * Readline / Emacs keyboard input handler bound to an `InputBufferController`.
 */
export function useTextInput({
  controller,
  onChange,
  onSubmit,
  onHistoryPrev,
  onHistoryNext,
  onExternalEditor,
  onImagePasteTrigger,
  multiline = true,
  isActive = true,
}: UseTextInputOptions): void {
  const textInputRegistry = useContext(ActiveTextInputContext)
  const hasKeybindingProvider = useOptionalKeybindingContext() !== null
  useEffect(() => {
    if (!isActive || !textInputRegistry) return
    return textInputRegistry.register()
  }, [isActive, textInputRegistry])

  const sync = useCallback(() => {
    onChange(controller.text, controller.cursor)
  }, [controller, onChange])

  useInput(
    useCallback(
      (input: string, key: Key, event: InputEvent) => {
        if (!isActive || event.immediatePropagationStopped) return

        // Enter / Shift+Enter
        if (key.return) {
          if (multiline && (key.shift || key.meta)) {
            controller.insert('\n')
            sync()
          } else {
            onSubmit?.(controller.text)
          }
          event.stopImmediatePropagation()
          return
        }

        // Backspace & Delete
        if (key.backspace) {
          controller.backspace()
          sync()
          event.stopImmediatePropagation()
          return
        }
        if (key.delete) {
          controller.deleteForward()
          sync()
          event.stopImmediatePropagation()
          return
        }

        // Arrow navigation & history
        if (key.leftArrow) {
          if (key.meta || key.ctrl) controller.moveWordBackward()
          else controller.moveLeft()
          sync()
          event.stopImmediatePropagation()
          return
        }
        if (key.rightArrow) {
          if (key.meta || key.ctrl) controller.moveWordForward()
          else controller.moveRight()
          sync()
          event.stopImmediatePropagation()
          return
        }
        if (key.home) {
          controller.moveLineStart()
          sync()
          event.stopImmediatePropagation()
          return
        }
        if (key.end) {
          controller.moveLineEnd()
          sync()
          event.stopImmediatePropagation()
          return
        }
        if (key.upArrow) {
          if (onHistoryPrev) {
            onHistoryPrev()
            event.stopImmediatePropagation()
          }
          return
        }
        if (key.downArrow) {
          if (onHistoryNext) {
            onHistoryNext()
            event.stopImmediatePropagation()
          }
          return
        }

        // Emacs Ctrl bindings
        if (key.ctrl) {
          const ch = input.toLowerCase()
          if (ch === 'a') {
            controller.moveLineStart()
            sync()
            event.stopImmediatePropagation()
            return
          }
          if (ch === 'e') {
            controller.moveLineEnd()
            sync()
            event.stopImmediatePropagation()
            return
          }
          if (ch === 'b') {
            controller.moveLeft()
            sync()
            event.stopImmediatePropagation()
            return
          }
          if (ch === 'd' && controller.text.length > 0) {
            controller.deleteForward()
            sync()
            event.stopImmediatePropagation()
            return
          }
          if (ch === 'f') {
            controller.moveRight()
            sync()
            event.stopImmediatePropagation()
            return
          }
          if (ch === 'k') {
            controller.killToEnd()
            sync()
            event.stopImmediatePropagation()
            return
          }
          if (ch === 'u') {
            controller.killToStart()
            sync()
            event.stopImmediatePropagation()
            return
          }
          if (ch === 'w') {
            controller.killWordBackward()
            sync()
            event.stopImmediatePropagation()
            return
          }
          if (ch === 'y') {
            controller.yank()
            sync()
            event.stopImmediatePropagation()
            return
          }
          if (!hasKeybindingProvider && (ch === '_' || ch === '-')) {
            controller.undo()
            sync()
            event.stopImmediatePropagation()
            return
          }
          if (!hasKeybindingProvider && ch === 's') {
            controller.toggleStash()
            sync()
            event.stopImmediatePropagation()
            return
          }
          if (!hasKeybindingProvider && ch === 'g') {
            onExternalEditor?.()
            event.stopImmediatePropagation()
            return
          }
          if (!hasKeybindingProvider && ch === 'v') {
            onImagePasteTrigger?.()
            event.stopImmediatePropagation()
            return
          }
          if (ch === 'j' && multiline) {
            controller.insert('\n')
            sync()
            event.stopImmediatePropagation()
            return
          }
          return
        }

        // Meta word motions
        if (key.meta) {
          const ch = input.toLowerCase()
          if (ch === 'b') {
            controller.moveWordBackward()
            sync()
            event.stopImmediatePropagation()
            return
          }
          if (ch === 'f') {
            controller.moveWordForward()
            sync()
            event.stopImmediatePropagation()
            return
          }
          if (!hasKeybindingProvider && ch === 'v') {
            onImagePasteTrigger?.()
            event.stopImmediatePropagation()
            return
          }
          return
        }

        if (key.isPasted) {
          if (key.isEmptyPaste || input.length === 0) {
            onImagePasteTrigger?.()
          } else {
            const normalized = input
              .replace(/\r\n/g, '\n')
              .replace(/\r/g, '\n')
            const sanitized = multiline
              ? normalized
                  .replace(/\t/g, '  ')
                  .replace(/[\x00-\x09\x0b-\x1f\x7f]/g, '')
              : normalized
                  .replace(/[\r\n\t]+/g, ' ')
                  .replace(/[\x00-\x1f\x7f]/g, '')
            if (sanitized.length > 0) {
              controller.insert(sanitized)
              sync()
            }
          }
          event.stopImmediatePropagation()
          return
        }

        if (key.escape || key.tab) return

        // Regular printable character / IME UTF-8 commit
        if (input && input.length > 0 && !/[\x00-\x1f\x7f]/.test(input)) {
          controller.insert(input)
          sync()
          event.stopImmediatePropagation()
        }
      },
      [
        isActive,
        multiline,
        hasKeybindingProvider,
        controller,
        sync,
        onSubmit,
        onHistoryPrev,
        onHistoryNext,
        onExternalEditor,
        onImagePasteTrigger,
      ],
    ),
    { isActive },
  )
}
