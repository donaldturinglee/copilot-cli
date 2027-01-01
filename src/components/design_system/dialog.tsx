import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { useRegisterOverlay } from '../../context/overlay_context.js'
import { ActiveTextInputContext } from '../../hooks/use_text_input.js'
import { Box } from '../../ink/components/box.js'
import { useInput } from '../../ink/hooks/use_input.js'
import type { ColorValue } from '../../ink/styles.js'
import { useKeybinding } from '../../keybindings/use_keybinding.js'
import { Byline } from './byline.js'
import { KeyboardShortcutHint } from './keyboard_shortcut_hint.js'
import { Pane } from './pane.js'
import { ThemedText } from './themed_text.js'

const NestedDialogRegistryContext = createContext<{
  registerChildDialog: () => () => void
} | null>(null)

export type DialogProps = {
  title: React.ReactNode
  subtitle?: React.ReactNode
  color?: ColorValue
  borderColor?: ColorValue
  onCancel?: () => void
  isCancelActive?: boolean
  cancelContext?: 'Confirmation' | 'Settings'
  dismissOnEnter?: boolean
  hideBorder?: boolean
  hideInputGuide?: boolean
  footer?: React.ReactNode
  width?: number
  overlayId?: string
  children: React.ReactNode
}

/**
 * 1:1 `v1` `<Pane>`-backed `<Dialog>` with top-line divider chrome, chained
 * `ActiveTextInputContext` protection, and nested child-dialog suspension so
 * sub-wizards and sub-dialogs never cancel ancestor `<Dialog>`s simultaneously.
 */
export function Dialog({
  title,
  subtitle,
  color,
  borderColor = 'permission',
  onCancel,
  isCancelActive = true,
  cancelContext = 'Settings',
  dismissOnEnter = false,
  hideBorder = false,
  hideInputGuide = false,
  footer,
  width,
  overlayId = 'dialog',
  children,
}: DialogProps): React.ReactNode {
  useRegisterOverlay(overlayId, true)
  const parentTextInputRegistry = useContext(ActiveTextInputContext)
  const parentDialogRegistry = useContext(NestedDialogRegistryContext)

  const [activeTextInputCount, setActiveTextInputCount] = useState(0)
  const activeTextInputCountRef = useRef(0)
  const [activeChildDialogCount, setActiveChildDialogCount] = useState(0)

  useEffect(() => {
    if (!parentDialogRegistry) return
    return parentDialogRegistry.registerChildDialog()
  }, [parentDialogRegistry])

  const registry = useMemo(
    () => ({
      register: () => {
        activeTextInputCountRef.current += 1
        setActiveTextInputCount(c => c + 1)
        const unsubParent = parentTextInputRegistry?.register()
        return () => {
          activeTextInputCountRef.current = Math.max(
            0,
            activeTextInputCountRef.current - 1,
          )
          setActiveTextInputCount(c => Math.max(0, c - 1))
          unsubParent?.()
        }
      },
    }),
    [parentTextInputRegistry],
  )

  const childDialogRegistry = useMemo(
    () => ({
      registerChildDialog: () => {
        setActiveChildDialogCount(c => c + 1)
        return () => {
          setActiveChildDialogCount(c => Math.max(0, c - 1))
        }
      },
    }),
    [],
  )

  const effectiveColor = color ?? borderColor
  const hasCancel =
    Boolean(onCancel) && isCancelActive && activeChildDialogCount === 0
  const confirmNoActive = hasCancel && activeTextInputCount === 0

  useKeybinding(
    'confirm:no',
    () => {
      if (activeTextInputCountRef.current > 0) return
      onCancel?.()
    },
    { context: cancelContext, isActive: confirmNoActive },
  )

  // Optional Enter-to-close for read-only informational dialogs, plus Escape
  // fallback while a child TextInput is active.
  useInput(
    useCallback(
      (_input, key, event) => {
        if (!hasCancel || event.immediatePropagationStopped) return
        if (activeTextInputCount > 0 && key.escape) {
          onCancel?.()
          event.stopImmediatePropagation()
          return
        }
        if (dismissOnEnter && activeTextInputCount === 0 && key.return) {
          onCancel?.()
          event.stopImmediatePropagation()
        }
      },
      [hasCancel, activeTextInputCount, dismissOnEnter, onCancel],
    ),
    {
      isActive:
        hasCancel && (activeTextInputCount > 0 || dismissOnEnter),
    },
  )

  const content = (
    <NestedDialogRegistryContext.Provider value={childDialogRegistry}>
      <ActiveTextInputContext.Provider value={registry}>
        <Box flexDirection="column" gap={1}>
          <Box flexDirection="column">
            <ThemedText bold color={effectiveColor}>
              {title}
            </ThemedText>
            {subtitle ? <ThemedText dimColor>{subtitle}</ThemedText> : null}
          </Box>
          <Box flexDirection="column">{children}</Box>
        </Box>
        {footer !== undefined ? (
          <Box flexDirection="column" marginTop={1}>
            {footer}
          </Box>
        ) : !hideInputGuide && hasCancel ? (
          <Box marginTop={1}>
            {dismissOnEnter ? (
              <Byline>
                <KeyboardShortcutHint shortcut="Enter/Esc" action="to close" />
              </Byline>
            ) : (
              <Byline>
                <KeyboardShortcutHint shortcut="Enter" action="confirm" />
                <KeyboardShortcutHint shortcut="Esc" action="to cancel" />
              </Byline>
            )}
          </Box>
        ) : null}
      </ActiveTextInputContext.Provider>
    </NestedDialogRegistryContext.Provider>
  )

  if (hideBorder) {
    return <Box flexDirection="column" width={width}>{content}</Box>
  }

  return <Pane color={effectiveColor}>{content}</Pane>
}
