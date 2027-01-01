import React from 'react'
import { useTerminalSize } from '../../hooks/use_terminal_size.js'
import { Box } from '../../ink/components/box.js'
import { useShortcutDisplay } from '../../keybindings/use_shortcut_display.js'
import { getPlatform } from '../../utilities/platform.js'
import { ThemedText } from '../design_system/themed_text.js'

function formatShortcut(shortcut: string): string {
  return shortcut.replace(/\+/g, ' + ')
}

export type PromptInputHelpMenuProps = {
  dimColor?: boolean
  fixedWidth?: boolean
  gap?: number
  paddingX?: number
}

export function PromptInputHelpMenu({
  dimColor = true,
  fixedWidth = true,
  gap,
  paddingX = 2,
}: PromptInputHelpMenuProps): React.ReactNode {
  const transcriptShortcut = formatShortcut(
    useShortcutDisplay('app:toggleTranscript', 'Global', 'ctrl+o'),
  )
  const todosShortcut = formatShortcut(
    useShortcutDisplay('app:toggleTodos', 'Global', 'ctrl+t'),
  )
  const undoShortcut = formatShortcut(
    useShortcutDisplay('chat:undo', 'Chat', 'ctrl+_'),
  )
  const stashShortcut = formatShortcut(
    useShortcutDisplay('chat:stash', 'Chat', 'ctrl+s'),
  )
  const cycleModeShortcut = formatShortcut(
    useShortcutDisplay('chat:cycleMode', 'Chat', 'shift+tab'),
  )
  const modelPickerShortcut = formatShortcut(
    useShortcutDisplay('chat:modelPicker', 'Chat', 'alt+p'),
  )
  const fastModeShortcut = formatShortcut(
    useShortcutDisplay('chat:fastMode', 'Chat', 'alt+o'),
  )
  const externalEditorShortcut = formatShortcut(
    useShortcutDisplay('chat:externalEditor', 'Chat', 'ctrl+g'),
  )
  const imagePasteShortcut = formatShortcut(
    useShortcutDisplay('chat:imagePaste', 'Chat', 'ctrl+v'),
  )
  const newlineHint =
    process.env.TERM_PROGRAM === 'Apple_Terminal'
      ? 'option + enter for newline'
      : 'shift + enter for newline'

  const { columns } = useTerminalSize()
  const isCompact = columns < 86

  return (
    <Box
      paddingX={paddingX}
      flexDirection="row"
      flexWrap={isCompact ? 'wrap' : 'nowrap'}
      gap={gap ?? (isCompact ? 2 : 0)}
    >
      <Box
        flexDirection="column"
        width={fixedWidth && !isCompact ? 24 : isCompact ? 26 : undefined}
      >
        <ThemedText dimColor={dimColor}>! for bash mode</ThemedText>
        <ThemedText dimColor={dimColor}>/ for commands</ThemedText>
        <ThemedText dimColor={dimColor}>@ for file paths</ThemedText>
        <ThemedText dimColor={dimColor}>&amp; for background</ThemedText>
        <ThemedText dimColor={dimColor}>/btw for side question</ThemedText>
      </Box>
      <Box
        flexDirection="column"
        width={fixedWidth && !isCompact ? 35 : isCompact ? 34 : undefined}
      >
        <ThemedText dimColor={dimColor}>
          double tap esc to clear input
        </ThemedText>
        <ThemedText dimColor={dimColor}>
          {cycleModeShortcut} to auto-accept edits
        </ThemedText>
        <ThemedText dimColor={dimColor}>
          {transcriptShortcut} for verbose output
        </ThemedText>
        <ThemedText dimColor={dimColor}>
          {todosShortcut} to toggle tasks
        </ThemedText>
        <ThemedText dimColor={dimColor}>{newlineHint}</ThemedText>
      </Box>
      <Box flexDirection="column">
        <ThemedText dimColor={dimColor}>{undoShortcut} to undo</ThemedText>
        {getPlatform() !== 'windows' ? (
          <ThemedText dimColor={dimColor}>ctrl + z to suspend</ThemedText>
        ) : null}
        <ThemedText dimColor={dimColor}>
          {imagePasteShortcut} to paste images
        </ThemedText>
        <ThemedText dimColor={dimColor}>
          {modelPickerShortcut} to switch model
        </ThemedText>
        <ThemedText dimColor={dimColor}>
          {fastModeShortcut} to toggle fast mode
        </ThemedText>
        <ThemedText dimColor={dimColor}>
          {stashShortcut} to stash prompt
        </ThemedText>
        <ThemedText dimColor={dimColor}>
          {externalEditorShortcut} to edit in $EDITOR
        </ThemedText>
        <ThemedText dimColor={dimColor}>/keybindings to customize</ThemedText>
      </Box>
    </Box>
  )
}
