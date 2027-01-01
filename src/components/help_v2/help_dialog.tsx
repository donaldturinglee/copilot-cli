import React, { useMemo, useState } from 'react'
import { FIGURES } from '../../constants/figures.js'
import { useTerminalSize } from '../../hooks/use_terminal_size.js'
import { Box } from '../../ink/components/box.js'
import { useInput } from '../../ink/hooks/use_input.js'
import { useShortcutDisplay } from '../../keybindings/use_shortcut_display.js'
import type { Command } from '../../types/command.js'
import { getCommandName, isCommandEnabled } from '../../types/command.js'
import { Dialog } from '../design_system/dialog.js'
import { Tab, Tabs } from '../design_system/tabs.js'
import { ThemedText } from '../design_system/themed_text.js'

export type HelpDialogProps = {
  commands: readonly Command[]
  onClose: () => void
}

const COMMANDS_PAGE_SIZE = 14

/**
 * Multi-tab `/help` reference dialog with scrollable command browsing and
 * human-readable keyboard shortcut descriptions.
 */
export function HelpDialog({
  commands,
  onClose,
}: HelpDialogProps): React.ReactNode {
  const { columns, rows } = useTerminalSize()
  const pageSize = Math.max(5, Math.min(COMMANDS_PAGE_SIZE, rows - 10))
  const cmdColumnWidth = Math.min(38, Math.max(30, Math.floor(columns * 0.36)))
  const [tab, setTab] = useState('commands')
  const [scrollOffset, setScrollOffset] = useState(0)

  const visibleCommands = useMemo(
    () =>
      commands
        .filter(c => !c.isHidden && isCommandEnabled(c))
        .slice()
        .sort((a, b) => getCommandName(a).localeCompare(getCommandName(b))),
    [commands],
  )

  const maxOffset = Math.max(0, visibleCommands.length - pageSize)
  const clampedOffset = Math.min(scrollOffset, maxOffset)

  useInput((_input, key, event) => {
    if (tab !== 'commands' || visibleCommands.length <= pageSize) {
      return
    }
    if (key.downArrow || (_input === 'j' && !key.ctrl && !key.meta)) {
      setScrollOffset(prev => Math.min(maxOffset, prev + 1))
      event.stopImmediatePropagation()
    } else if (key.upArrow || (_input === 'k' && !key.ctrl && !key.meta)) {
      setScrollOffset(prev => Math.max(0, prev - 1))
      event.stopImmediatePropagation()
    } else if (key.pageDown) {
      setScrollOffset(prev => Math.min(maxOffset, prev + pageSize))
      event.stopImmediatePropagation()
    } else if (key.pageUp) {
      setScrollOffset(prev => Math.max(0, prev - pageSize))
      event.stopImmediatePropagation()
    }
  })

  const interruptKey = useShortcutDisplay('app:interrupt', 'Global', 'ctrl+c')
  const exitKey = useShortcutDisplay('app:exit', 'Global', 'ctrl+d')
  const transcriptKey = useShortcutDisplay(
    'app:toggleTranscript',
    'Global',
    'ctrl+o',
  )
  const todosKey = useShortcutDisplay('app:toggleTodos', 'Global', 'ctrl+t')
  const historyKey = useShortcutDisplay('history:search', 'Global', 'ctrl+r')
  const quickOpenKey = useShortcutDisplay(
    'app:quickOpen',
    'Global',
    'ctrl+shift+p',
  )
  const searchKey = useShortcutDisplay(
    'app:globalSearch',
    'Global',
    'ctrl+shift+f',
  )
  const cycleModeKey = useShortcutDisplay(
    'chat:cycleMode',
    'Chat',
    'shift+tab',
  )
  const modelKey = useShortcutDisplay('chat:modelPicker', 'Chat', 'alt+p')
  const fastKey = useShortcutDisplay('chat:fastMode', 'Chat', 'alt+o')
  const thinkingKey = useShortcutDisplay(
    'chat:thinkingToggle',
    'Chat',
    'alt+t',
  )
  const editorKey = useShortcutDisplay('chat:externalEditor', 'Chat', 'ctrl+g')
  const stashKey = useShortcutDisplay('chat:stash', 'Chat', 'ctrl+s')
  const undoKey = useShortcutDisplay('chat:undo', 'Chat', 'ctrl+_')

  const shortcutRows: ReadonlyArray<[string, string]> = [
    [interruptKey, 'Interrupt active response or confirm exit'],
    [exitKey, 'Exit session when prompt is empty'],
    ['esc × 2', 'Clear non-empty draft or open /rewind checkpoints'],
    [cycleModeKey, 'Cycle permission mode (default / acceptEdits / plan)'],
    [modelKey, 'Open interactive LLM model picker'],
    [fastKey, 'Toggle fast mode'],
    [thinkingKey, 'Toggle extended thinking'],
    [transcriptKey, 'Expand or collapse verbose tool output'],
    [todosKey, 'Toggle task & teammate list'],
    [historyKey, 'Reverse-search prompt history'],
    [editorKey, 'Edit current prompt in $EDITOR'],
    [stashKey, 'Stash or restore draft prompt'],
    [undoKey, 'Undo prompt edit'],
    [quickOpenKey, 'Fuzzy quick-open workspace @file'],
    [searchKey, 'Search conversation transcript'],
  ]

  const pageSlice = visibleCommands.slice(
    clampedOffset,
    clampedOffset + pageSize,
  )
  const hiddenAbove = clampedOffset
  const hiddenBelow = Math.max(
    0,
    visibleCommands.length - (clampedOffset + pageSlice.length),
  )

  return (
    <Dialog
      title="Copilot CLI Help"
      subtitle="Tab/←/→ switch tabs · ↑/↓ scroll commands"
      overlayId="help-dialog"
      dismissOnEnter={true}
      onCancel={onClose}
    >
      <Tabs activeTabId={tab} onTabChange={setTab}>
        <Tab id="commands" title={`Commands (${visibleCommands.length})`}>
          <Box flexDirection="column">
            {hiddenAbove > 0 ? (
              <ThemedText dimColor>
                {FIGURES.arrowUp} {hiddenAbove} more above
              </ThemedText>
            ) : null}
            {pageSlice.map(cmd => (
              <Box key={cmd.name} flexDirection="row" gap={2}>
                <Box width={cmdColumnWidth} flexShrink={0}>
                  <ThemedText wrap="truncate-end">
                    <ThemedText color="claude" bold>
                      /{getCommandName(cmd)}
                    </ThemedText>
                    {cmd.argumentHint ? (
                      <ThemedText dimColor> {cmd.argumentHint}</ThemedText>
                    ) : null}
                  </ThemedText>
                </Box>
                <Box flexShrink={1}>
                  <ThemedText dimColor wrap="truncate-end">
                    {cmd.description}
                  </ThemedText>
                </Box>
              </Box>
            ))}
            {hiddenBelow > 0 ? (
              <ThemedText dimColor>
                {FIGURES.arrowDown} {hiddenBelow} more below (↑/↓ or PgUp/PgDn to
                scroll)
              </ThemedText>
            ) : null}
          </Box>
        </Tab>

        <Tab id="shortcuts" title="Shortcuts">
          <Box flexDirection="column">
            {shortcutRows.map(([chord, desc]) => (
              <Box key={chord} flexDirection="row" gap={2}>
                <Box width={18} flexShrink={0}>
                  <ThemedText color="suggestion" bold>
                    {chord}
                  </ThemedText>
                </Box>
                <ThemedText dimColor>{desc}</ThemedText>
              </Box>
            ))}
          </Box>
        </Tab>

        <Tab id="tips" title="Tips">
          <Box flexDirection="column" gap={0}>
            <ThemedText>
              • Prefix a line with `!` to run a shell command directly.
            </ThemedText>
            <ThemedText>
              • Type `@` to fuzzy-complete workspace files or agents.
            </ThemedText>
            <ThemedText>
              • Type `/` and press `Enter` or `Tab` to complete slash commands.
            </ThemedText>
            <ThemedText>
              • Run `/provider` or `/model` to switch across Anthropic, OpenAI,
              Gemini, or local Ollama/vLLM.
            </ThemedText>
            <ThemedText>
              • Run `/keybindings` to customize `~/.copilot/keybindings.json`.
            </ThemedText>
          </Box>
        </Tab>
      </Tabs>
    </Dialog>
  )
}
