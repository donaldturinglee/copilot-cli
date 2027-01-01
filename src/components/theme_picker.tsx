import React from 'react'
import { useTerminalSize } from '../hooks/use_terminal_size.js'
import { Box } from '../ink/components/box.js'
import { useKeybinding } from '../keybindings/use_keybinding.js'
import {
  useOptionalAppState,
  useOptionalAppStateStore,
} from '../state/app_state.js'
import { updateSettingsForSource } from '../utilities/settings/settings.js'
import type { ThemeName } from '../utilities/theme.js'
import { Select } from './custom_select/select.js'
import { Byline } from './design_system/byline.js'
import { KeyboardShortcutHint } from './design_system/keyboard_shortcut_hint.js'
import { Pane } from './design_system/pane.js'
import { ThemedBox } from './design_system/themed_box.js'
import { ThemedText } from './design_system/themed_text.js'
import { usePreviewTheme, useTheme } from './design_system/theme_provider.js'
import { StructuredDiff } from './structured_diff.js'

const THEME_OPTIONS: ReadonlyArray<{ label: string; value: ThemeName }> = [
  { label: 'Dark mode', value: 'dark' },
  { label: 'Light mode', value: 'light' },
  { label: 'Dark mode (colorblind-friendly)', value: 'dark-daltonized' },
  { label: 'Light mode (colorblind-friendly)', value: 'light-daltonized' },
  { label: 'Dark mode (ANSI colors only)', value: 'dark-ansi' },
  { label: 'Light mode (ANSI colors only)', value: 'light-ansi' },
]

export type ThemePickerProps = {
  onSelect?: (theme: ThemeName) => void
  onThemeSelect?: (theme: ThemeName) => void
  onCancel?: () => void
  showIntroText?: boolean
  helpText?: string
  showHelpTextBelow?: boolean
  hideEscToCancel?: boolean
  persistSyntaxToggle?: boolean
}

export function ThemePicker({
  onSelect,
  onThemeSelect,
  onCancel,
  showIntroText = false,
  helpText = '',
  showHelpTextBelow = false,
  hideEscToCancel = false,
  persistSyntaxToggle = true,
}: ThemePickerProps): React.ReactNode {
  const [currentTheme, setTheme] = useTheme()
  const { previewTheme, setPreviewTheme, savePreview, cancelPreview } =
    usePreviewTheme()
  const didCommitRef = React.useRef(false)
  const cancelPreviewRef = React.useRef(cancelPreview)
  cancelPreviewRef.current = cancelPreview

  React.useEffect(() => {
    return () => {
      if (!didCommitRef.current) {
        cancelPreviewRef.current()
      }
    }
  }, [])
  const { columns } = useTerminalSize()
  const store = useOptionalAppStateStore()
  const storeSyntaxDisabled = useOptionalAppState(
    s => s.settings.syntaxHighlightingDisabled === true,
  )
  const [localSyntaxDisabled, setLocalSyntaxDisabled] = React.useState(false)
  const syntaxHighlightingDisabled =
    storeSyntaxDisabled ?? localSyntaxDisabled

  useKeybinding(
    'theme:toggleSyntaxHighlighting',
    () => {
      const nextVal = !syntaxHighlightingDisabled
      setLocalSyntaxDisabled(nextVal)
      if (persistSyntaxToggle) {
        updateSettingsForSource('userSettings', {
          syntaxHighlightingDisabled: nextVal,
        } as Parameters<typeof updateSettingsForSource>[1])
      }
      if (!store) return
      store.setState(prev => ({
        ...prev,
        settings: {
          ...prev.settings,
          syntaxHighlightingDisabled: nextVal,
        },
      }))
    },
    { context: 'ThemePicker' },
  )

  const handleConfirm = (selected: ThemeName) => {
    didCommitRef.current = true
    savePreview()
    setTheme(selected)
    onThemeSelect?.(selected)
    onSelect?.(selected)
  }

  const handleCancel = () => {
    didCommitRef.current = true
    cancelPreview()
    onCancel?.()
  }

  const previewWidth = Math.max(36, Math.min(columns - 4, 88))

  const content = (
    <Box flexDirection="column" gap={1}>
      <Box flexDirection="column" gap={1}>
        {showIntroText ? (
          <ThemedText>Let&apos;s get started.</ThemedText>
        ) : (
          <ThemedText bold color="permission">
            Theme
          </ThemedText>
        )}
        <Box flexDirection="column">
          <ThemedText bold>
            Choose the text style that looks best with your terminal
          </ThemedText>
          {helpText && !showHelpTextBelow ? (
            <ThemedText dimColor>{helpText}</ThemedText>
          ) : null}
        </Box>
        <Select<ThemeName>
          options={THEME_OPTIONS}
          defaultValue={currentTheme}
          visibleOptionCount={THEME_OPTIONS.length}
          onFocus={t => setPreviewTheme(t)}
          onChange={handleConfirm}
          onCancel={handleCancel}
        />
      </Box>

      <Box flexDirection="column" width={previewWidth}>
        <ThemedBox
          flexDirection="column"
          borderTop={true}
          borderBottom={true}
          borderLeft={false}
          borderRight={false}
          borderStyle="dashed"
          borderColor="subtle"
        >
          <StructuredDiff
            patch={{
              oldStart: 1,
              newStart: 1,
              oldLines: 4,
              newLines: 4,
              lines: [
                ' function greet() {',
                '-  console.log("Hello, World!");',
                '+  console.log("Hello, Copilot!");',
                ' }',
              ],
            }}
            dim={false}
            filePath="demo.js"
            firstLine={null}
            width={previewWidth}
          />
        </ThemedBox>
        <ThemedText dimColor>
          {' '}
          {syntaxHighlightingDisabled
            ? 'Syntax highlighting disabled (ctrl+t to enable)'
            : `Syntax theme: ${previewTheme ?? currentTheme} (ctrl+t to disable)`}
        </ThemedText>
        {helpText && showHelpTextBelow ? (
          <ThemedText dimColor>{helpText}</ThemedText>
        ) : null}
      </Box>
    </Box>
  )

  if (!showIntroText) {
    return (
      <Pane color="permission">
        <Box flexDirection="column">
          {content}
          {!hideEscToCancel ? (
            <Box marginTop={1}>
              <Byline>
                <KeyboardShortcutHint shortcut="Enter" action="select" />
                <KeyboardShortcutHint shortcut="Esc" action="cancel" />
              </Byline>
            </Box>
          ) : null}
        </Box>
      </Pane>
    )
  }

  return content
}
