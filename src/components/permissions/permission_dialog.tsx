import React, {
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
} from 'react'
import { useRegisterOverlay } from '../../context/overlay_context.js'
import { useTerminalSize } from '../../hooks/use_terminal_size.js'
import { ActiveTextInputContext } from '../../hooks/use_text_input.js'
import { Box } from '../../ink/components/box.js'
import { useInput } from '../../ink/hooks/use_input.js'
import { useKeybinding } from '../../keybindings/use_keybinding.js'
import type { ThemeColorKey } from '../design_system/color.js'
import { KeyboardShortcutHint } from '../design_system/keyboard_shortcut_hint.js'
import { ThemedBox } from '../design_system/themed_box.js'
import { ThemedText } from '../design_system/themed_text.js'
import { PermissionRequestTitle } from './permission_request_title.js'

export type PermissionDialogContainerProps = {
  title: string
  subtitle?: React.ReactNode
  color?: ThemeColorKey
  titleColor?: ThemeColorKey
  innerPaddingX?: number
  width?: number
  overlayId?: string
  workerName?: string
  titleRight?: React.ReactNode
  onCancel?: () => void
  cancelContext?: 'Confirmation' | 'Settings'
  onCycleMode?: () => void
  children: React.ReactNode
}

/**
 * 1:1 `v1` top-horizontal-rule PermissionDialog (`borderStyle="round"`,
 * `borderLeft={false}`, `borderRight={false}`, `borderBottom={false}`),
 * with chained `ActiveTextInputContext` protection so typing `'y'`/`'n'`
 * inside inline feedback inputs never prematurely resolves `confirm:no`.
 */
export function PermissionDialog({
  title,
  subtitle,
  color = 'permission',
  titleColor,
  innerPaddingX = 1,
  width,
  overlayId = 'permission-dialog',
  workerName,
  titleRight,
  onCancel,
  cancelContext = 'Confirmation',
  onCycleMode,
  children,
}: PermissionDialogContainerProps): React.ReactNode {
  useRegisterOverlay(overlayId, true)
  const { columns } = useTerminalSize()
  const clampedWidth =
    width !== undefined ? Math.min(width, Math.max(24, columns)) : undefined
  const parentTextInputRegistry = useContext(ActiveTextInputContext)
  const [activeTextInputCount, setActiveTextInputCount] = useState(0)
  const activeTextInputCountRef = useRef(0)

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

  useKeybinding(
    'confirm:no',
    () => {
      if (activeTextInputCountRef.current > 0) return
      onCancel?.()
    },
    {
      context: cancelContext,
      isActive: Boolean(onCancel) && activeTextInputCount === 0,
    },
  )

  useKeybinding(
    'confirm:cycleMode',
    () => {
      onCycleMode?.()
    },
    {
      context: 'Confirmation',
      isActive: Boolean(onCycleMode),
    },
  )

  useInput(
    useCallback(
      (_input, key, event) => {
        if (!onCancel || event.immediatePropagationStopped) return
        if (activeTextInputCount > 0 && key.escape) {
          onCancel()
          event.stopImmediatePropagation()
        }
      },
      [activeTextInputCount, onCancel],
    ),
    { isActive: Boolean(onCancel) && activeTextInputCount > 0 },
  )

  return (
    <ActiveTextInputContext.Provider value={registry}>
      <ThemedBox
        flexDirection="column"
        borderStyle="round"
        borderColor={color}
        borderLeft={false}
        borderRight={false}
        borderBottom={false}
        marginTop={1}
        width={clampedWidth}
      >
        <Box paddingX={1} flexDirection="column" marginBottom={1}>
          <Box justifyContent="space-between">
            <PermissionRequestTitle
              title={title}
              subtitle={subtitle}
              color={titleColor ?? color}
              workerName={workerName}
            />
            {titleRight}
          </Box>
        </Box>
        <Box flexDirection="column" paddingX={innerPaddingX}>
          {children}
        </Box>
        {onCancel ? (
          <Box paddingX={innerPaddingX} marginTop={1}>
            <ThemedText dimColor>
              <KeyboardShortcutHint shortcut="Esc" action="to cancel" />
            </ThemedText>
          </Box>
        ) : null}
      </ThemedBox>
    </ActiveTextInputContext.Provider>
  )
}
