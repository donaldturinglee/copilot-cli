import React, { useCallback, useRef, useState } from 'react'
import { LIGHTNING_BOLT } from '../../constants/figures.js'
import type { PromptHistoryEntry } from '../../history.js'
import { useArrowKeyHistory } from '../../hooks/use_arrow_key_history.js'
import { useInputBuffer } from '../../hooks/use_input_buffer.js'
import { usePasteHandler } from '../../hooks/use_paste_handler.js'
import { useTextInput } from '../../hooks/use_text_input.js'
import { useTypeahead } from '../../hooks/use_typeahead.js'
import { colorize } from '../../ink/colorize.js'
import { Box } from '../../ink/components/box.js'
import type { InputEvent } from '../../ink/events/input_event.js'
import type { Key } from '../../ink/events/keyboard_event.js'
import { useInput } from '../../ink/hooks/use_input.js'
import type { BorderTextOptions } from '../../ink/styles.js'
import { useOptionalKeybindingContext } from '../../keybindings/keybinding_context.js'
import { useKeybindings } from '../../keybindings/use_keybinding.js'
import type { Command } from '../../types/command.js'
import { getCommandName } from '../../types/command.js'
import type { PermissionMode } from '../../types/permissions.js'
import { launchExternalEditor } from '../../utilities/editor.js'
import type { QueuedPromptItem } from '../../utilities/message_queue_manager.js'
import type {
  FileSuggestionEngine,
  MentionResource,
} from '../../utilities/suggestions/file_suggestions.js'
import type { ThemeName } from '../../utilities/theme.js'
import type { VimMode } from '../../vim/types.js'
import { useOptionalAppStateStore } from '../../state/app_state.js'
import { BaseTextInput } from '../base_text_input.js'
import type { ThemeColorKey } from '../design_system/color.js'
import { ThemedBox } from '../design_system/themed_box.js'
import { ThemedText } from '../design_system/themed_text.js'
import { useTheme } from '../design_system/theme_provider.js'
import { VimTextInput } from '../vim_text_input.js'
import { PromptInputFooter } from './prompt_input_footer.js'
import { PromptInputModeIndicator } from './prompt_input_mode_indicator.js'

export type PromptInputProps = {
  value: string
  onChange: (value: string) => void
  onSubmit: (value: string) => void
  commands: readonly Command[]
  fileEngine: FileSuggestionEngine
  historyEntries?: readonly PromptHistoryEntry[]
  queuedItems?: readonly QueuedPromptItem[]
  members?: readonly MentionResource[]
  mcpResources?: readonly MentionResource[]
  agents?: readonly MentionResource[]
  permissionMode?: PermissionMode
  vimEnabled?: boolean
  fastMode?: boolean
  model?: string
  statusLineCommand?: string
  usedTokens?: number
  contextWindow?: number
  fullscreen?: boolean
  isLoading?: boolean
  isActive?: boolean
  placeholder?: string
  columns?: number
  cwd?: string
  exitMessage?: { show: boolean; key?: string }
  onCyclePermissionMode?: () => void
  onOpenHistorySearch?: () => void
  onOpenModelPicker?: () => void
  onToggleFastMode?: () => void
  onToggleThinking?: () => void
  onImagePasteTrigger?: () => void
  onOpenBackgroundTasks?: () => void
  onKillBackgroundAgents?: () => void
}

const AGENT_COLOR_TO_THEME_KEY: Record<string, ThemeColorKey> = {
  red: 'red_FOR_SUBAGENTS_ONLY',
  blue: 'blue_FOR_SUBAGENTS_ONLY',
  green: 'green_FOR_SUBAGENTS_ONLY',
  yellow: 'yellow_FOR_SUBAGENTS_ONLY',
  purple: 'purple_FOR_SUBAGENTS_ONLY',
  orange: 'orange_FOR_SUBAGENTS_ONLY',
  pink: 'pink_FOR_SUBAGENTS_ONLY',
  cyan: 'cyan_FOR_SUBAGENTS_ONLY',
}

function buildFastBorderText(
  fastMode: boolean,
  themeName: ThemeName,
): BorderTextOptions | undefined {
  if (!fastMode) return undefined
  const bolt = colorize(LIGHTNING_BOLT, 'fastMode', 'foreground', themeName)
  const label = colorize('/fast', 'inactive', 'foreground', themeName)
  return {
    content: ` ${bolt} ${label} `,
    position: 'top',
    align: 'end',
    offset: 0,
  }
}

/**
 * 1:1 `v1` interactive REPL input composer:
 * - Top & bottom horizontal divider lines (`borderLeft={false}`, `borderRight={false}`)
 *   colored `bashBorder` in `!` shell mode and `promptBorder` in prompt mode
 * - Top-right embedded `↯ /fast` border badge when fast mode is active
 * - `PromptInputModeIndicator` (`❯ ` / `! `)
 * - `?` on empty buffer toggles 3-column `<PromptInputHelpMenu />`
 * - Borderless 2-column `<PromptInputFooterSuggestions />` below bottom rule
 * - `<PromptInputFooter />` (`-- INSERT --`, `⏵⏵ accept edits on`, `⏸ plan mode on`,
 *   `? for shortcuts`, `esc to interrupt`, background tasks pill, notifications)
 */
export function PromptInput({
  value,
  onChange,
  onSubmit,
  commands,
  fileEngine,
  historyEntries = [],
  queuedItems = [],
  members = [],
  mcpResources = [],
  agents = [],
  permissionMode = 'default',
  vimEnabled = false,
  fastMode = false,
  model = 'claude-sonnet-4-6',
  statusLineCommand,
  usedTokens = 0,
  contextWindow = 200_000,
  fullscreen = false,
  isLoading = false,
  isActive = true,
  placeholder = '',
  columns = 80,
  cwd = '',
  exitMessage,
  onCyclePermissionMode,
  onOpenHistorySearch,
  onOpenModelPicker,
  onToggleFastMode,
  onToggleThinking,
  onImagePasteTrigger,
  onOpenBackgroundTasks,
  onKillBackgroundAgents,
}: PromptInputProps): React.ReactNode {
  const [themeName] = useTheme()
  const hasKeybindingProvider = useOptionalKeybindingContext() !== null
  const optionalStore = useOptionalAppStateStore()
  const rawAgentCtx = optionalStore?.getState().standaloneAgentContext as
    | { name?: string; color?: string }
    | undefined
  const sessionAccentColor: ThemeColorKey | undefined = rawAgentCtx?.color
    ? AGENT_COLOR_TO_THEME_KEY[rawAgentCtx.color]
    : undefined
  const { controller, hasStash, notify } = useInputBuffer(value)
  const [vimMode, setVimMode] = useState<VimMode>('INSERT')
  const [helpOpen, setHelpOpen] = useState(false)
  const [isPasting, setIsPasting] = useState(false)
  const lastClearEscRef = useRef(0)

  if (controller.text !== value) {
    controller.setValue(value, Math.min(controller.cursor, value.length), false)
  }

  const syncValue = useCallback(
    (nextText: string, nextCursor?: number) => {
      controller.setValue(nextText, nextCursor ?? nextText.length, false)
      onChange(nextText)
      notify()
    },
    [controller, onChange, notify],
  )

  const history = useArrowKeyHistory(
    historyEntries,
    () => controller.text,
    next => {
      setHelpOpen(false)
      syncValue(next, next.length)
    },
  )

  const typeahead = useTypeahead({
    input: controller.text,
    cursor: controller.cursor,
    commands,
    fileEngine,
    historyEntries,
    members,
    mcpResources,
    agents,
    cwd,
  })

  const { handlePaste } = usePasteHandler({
    onInsertText: inserted => {
      setIsPasting(false)
      setHelpOpen(false)
      controller.insert(inserted)
      onChange(controller.text)
      notify()
    },
    onEmptyPaste: () => {
      setIsPasting(false)
      onImagePasteTrigger?.()
    },
  })

  const handleOpenExternalEditor = useCallback(() => {
    const res = launchExternalEditor(controller.text)
    if (res.ok) {
      setHelpOpen(false)
      syncValue(res.text, res.text.length)
    }
  }, [controller.text, syncValue])

  const handleSubmit = useCallback(
    (submitted: string) => {
      setHelpOpen(false)
      if (!submitted.trim()) return
      history.reset()
      onSubmit(submitted)
      if (hasStash) {
        controller.toggleStash()
        onChange(controller.text)
        notify()
      }
    },
    [controller, hasStash, history, notify, onChange, onSubmit],
  )

  useKeybindings(
    {
      'chat:killAgents': () => {
        setHelpOpen(false)
        onKillBackgroundAgents?.()
      },
      'chat:cycleMode': () => {
        if (onCyclePermissionMode) {
          setHelpOpen(false)
          onCyclePermissionMode()
        }
      },
      'chat:modelPicker': () => {
        if (onOpenModelPicker) {
          setHelpOpen(false)
          onOpenModelPicker()
        }
      },
      'chat:fastMode': () => {
        if (onToggleFastMode) {
          setHelpOpen(false)
          onToggleFastMode()
        }
      },
      'chat:thinkingToggle': () => {
        if (onToggleThinking) {
          setHelpOpen(false)
          onToggleThinking()
        }
      },
      'chat:externalEditor': handleOpenExternalEditor,
      'chat:stash': () => {
        setHelpOpen(false)
        controller.toggleStash()
        onChange(controller.text)
        notify()
      },
      'chat:undo': () => {
        setHelpOpen(false)
        controller.undo()
        onChange(controller.text)
        notify()
      },
      'chat:imagePaste': () => {
        onImagePasteTrigger?.()
      },
    },
    { context: 'Chat', isActive },
  )

  // Intercept `?` on empty input (toggles PromptInputHelpMenu just like v1),
  // empty-input `↓` background tasks navigation, and typeahead navigation
  useInput(
    useCallback(
      (input: string, key: Key, event: InputEvent) => {
        if (!isActive || event.immediatePropagationStopped) return

        if (key.isPasted) {
          setIsPasting(true)
          handlePaste(input, Boolean(key.isEmptyPaste || input.length === 0))
          event.stopImmediatePropagation()
          return
        }

        if (
          input === '?' &&
          !key.ctrl &&
          !key.meta &&
          controller.text.length === 0 &&
          (!vimEnabled || vimMode === 'INSERT')
        ) {
          setHelpOpen(prev => !prev)
          event.stopImmediatePropagation()
          return
        }

        if (helpOpen && (key.escape || key.backspace || key.delete || key.return)) {
          setHelpOpen(false)
          if (key.escape) {
            event.stopImmediatePropagation()
            return
          }
        }

        if (!hasKeybindingProvider) {
          if (key.tab && key.shift && onCyclePermissionMode) {
            setHelpOpen(false)
            onCyclePermissionMode()
            event.stopImmediatePropagation()
            return
          }

          if (key.ctrl && input.toLowerCase() === 'r' && onOpenHistorySearch) {
            setHelpOpen(false)
            onOpenHistorySearch()
            event.stopImmediatePropagation()
            return
          }

          if (key.meta && !key.ctrl) {
            const ch = input.toLowerCase()
            if (ch === 'p' && onOpenModelPicker) {
              setHelpOpen(false)
              onOpenModelPicker()
              event.stopImmediatePropagation()
              return
            }
            if (ch === 'o' && onToggleFastMode) {
              setHelpOpen(false)
              onToggleFastMode()
              event.stopImmediatePropagation()
              return
            }
            if (ch === 't' && onToggleThinking) {
              setHelpOpen(false)
              onToggleThinking()
              event.stopImmediatePropagation()
              return
            }
          }
        }

        if (typeahead.isOpen) {
          if (key.return && !key.shift && !key.meta) {
            const selected = typeahead.suggestions[typeahead.selectedIndex]
            if (selected) {
              if (typeahead.tier === 'tier5_leading_slash') {
                const typedName = controller.text
                  .trim()
                  .replace(/^\//, '')
                  .toLowerCase()
                const exactCmd =
                  typeahead.selectedIndex === 0
                    ? commands.find(c => {
                        const primary = getCommandName(c).toLowerCase()
                        if (primary === typedName) return true
                        return (c.aliases ?? []).some(
                          a => a.toLowerCase() === typedName,
                        )
                      })
                    : undefined

                if (
                  exactCmd &&
                  !exactCmd.argumentHint?.trim().startsWith('<')
                ) {
                  const toRun = controller.text.trim()
                  syncValue('', 0)
                  handleSubmit(toRun)
                  event.stopImmediatePropagation()
                  return
                }

                const pickedName = selected.insertText
                  .trim()
                  .replace(/^\//, '')
                  .toLowerCase()
                const pickedCmd = commands.find(
                  c => getCommandName(c).toLowerCase() === pickedName,
                )
                if (pickedCmd?.argumentHint?.trim().startsWith('<')) {
                  const accepted = typeahead.acceptSelected()
                  if (accepted) {
                    syncValue(accepted.text, accepted.cursor)
                  }
                } else {
                  const toRun = selected.insertText.trim()
                  syncValue('', 0)
                  handleSubmit(toRun)
                }
                event.stopImmediatePropagation()
                return
              }

              if (typeahead.tier === 'tier4_command_args') {
                const toRun = selected.insertText.trim()
                syncValue('', 0)
                handleSubmit(toRun)
                event.stopImmediatePropagation()
                return
              }

              const accepted = typeahead.acceptSelected()
              if (accepted) {
                syncValue(accepted.text, accepted.cursor)
              }
              event.stopImmediatePropagation()
              return
            }
          }
          if (key.tab) {
            const accepted = typeahead.acceptSelected()
            if (accepted) {
              syncValue(accepted.text, accepted.cursor)
            }
            event.stopImmediatePropagation()
            return
          }
          if (key.downArrow) {
            typeahead.selectNext()
            event.stopImmediatePropagation()
            return
          }
          if (key.upArrow) {
            typeahead.selectPrevious()
            event.stopImmediatePropagation()
            return
          }
          if (key.escape) {
            typeahead.dismiss()
            event.stopImmediatePropagation()
            return
          }
        }

        if (
          key.downArrow &&
          !key.shift &&
          !key.ctrl &&
          !key.meta &&
          controller.text.length === 0 &&
          history.historyIndex === -1 &&
          onOpenBackgroundTasks
        ) {
          setHelpOpen(false)
          onOpenBackgroundTasks()
          event.stopImmediatePropagation()
          return
        }

        if (
          key.escape &&
          controller.text.length > 0 &&
          (!vimEnabled || vimMode === 'NORMAL')
        ) {
          const now = Date.now()
          if (key.meta || now - lastClearEscRef.current <= 800) {
            lastClearEscRef.current = 0
            controller.setValue('', 0, true)
            onChange('')
            notify()
            event.stopImmediatePropagation()
            return
          }
          lastClearEscRef.current = now
        }
      },
      [
        isActive,
        hasKeybindingProvider,
        controller,
        vimEnabled,
        vimMode,
        helpOpen,
        history.historyIndex,
        onCyclePermissionMode,
        onOpenHistorySearch,
        onOpenModelPicker,
        onToggleFastMode,
        onToggleThinking,
        onOpenBackgroundTasks,
        typeahead,
        commands,
        syncValue,
        handleSubmit,
        handlePaste,
        onChange,
        notify,
      ],
    ),
    { isActive },
  )

  useTextInput({
    controller,
    onChange: next => {
      if (helpOpen) setHelpOpen(false)
      onChange(next)
      notify()
    },
    onSubmit: handleSubmit,
    onHistoryPrev: history.navigatePrevious,
    onHistoryNext: history.navigateNext,
    onExternalEditor: handleOpenExternalEditor,
    onImagePasteTrigger,
    multiline: true,
    isActive: isActive && !vimEnabled,
  })

  const isBashMode = controller.text.startsWith('!')
  const visualMode = isBashMode ? 'bash' : 'prompt'
  const displayValue = isBashMode ? controller.text.slice(1) : controller.text
  const displayCursor = isBashMode
    ? Math.max(0, controller.cursor - 1)
    : controller.cursor

  return (
    <Box
      flexDirection="column"
      marginTop={1}
      width={columns}
      onPaste={ev => {
        setIsPasting(true)
        handlePaste(ev.text, ev.text.length === 0)
      }}
    >
      {queuedItems.length > 0 ? (
        <Box flexDirection="column" paddingX={2} marginBottom={0}>
          {queuedItems.map(q => (
            <ThemedText key={q.id} dimColor wrap="truncate-end">
              {'  '}❯ {q.text}
            </ThemedText>
          ))}
        </Box>
      ) : null}

      {hasStash ? (
        <Box paddingLeft={2}>
          <ThemedText dimColor>
            › Stashed (auto-restores after submit · ctrl+s)
          </ThemedText>
        </Box>
      ) : null}

      <ThemedBox
        flexDirection="row"
        alignItems="flex-start"
        justifyContent="flex-start"
        borderStyle="round"
        borderColor={
          isBashMode ? 'bashBorder' : (sessionAccentColor ?? 'promptBorder')
        }
        borderLeft={false}
        borderRight={false}
        borderTop={true}
        borderBottom={true}
        width={columns}
        borderText={buildFastBorderText(fastMode, themeName)}
      >
        <PromptInputModeIndicator
          mode={visualMode}
          isLoading={isLoading}
          themeColor={sessionAccentColor}
        />
        <Box flexGrow={1} flexShrink={1}>
          {vimEnabled ? (
            <VimTextInput
              value={controller.text}
              placeholder={placeholder}
              initialMode={vimMode}
              isActive={isActive}
              displayOffset={isBashMode ? 1 : 0}
              viewportWidth={Math.max(20, columns - 4)}
              onChange={(nextText, nextCursor, nextMode) => {
                setVimMode(nextMode)
                if (controller.text.length === 0 && nextText === '?') {
                  controller.setValue('', 0, false)
                  setHelpOpen(v => !v)
                  notify()
                  return
                }
                if (helpOpen) setHelpOpen(false)
                controller.setValue(nextText, nextCursor, false)
                onChange(nextText)
                notify()
              }}
              onSubmit={handleSubmit}
              onModeChange={setVimMode}
            />
          ) : (
            <BaseTextInput
              value={displayValue}
              cursor={displayCursor}
              placeholder={placeholder}
              showCursor={isActive}
              multiline={true}
              viewportWidth={Math.max(20, columns - 4)}
            />
          )}
        </Box>
      </ThemedBox>

      <PromptInputFooter
        cwd={cwd}
        model={model}
        mode={visualMode}
        permissionMode={permissionMode}
        vimEnabled={vimEnabled}
        vimMode={vimMode}
        helpOpen={helpOpen}
        suppressHint={controller.text.length > 0}
        isLoading={isLoading}
        isPasting={isPasting}
        exitMessage={exitMessage}
        suggestions={typeahead.isOpen ? typeahead.suggestions : []}
        selectedSuggestion={typeahead.selectedIndex}
        statusLineCommand={statusLineCommand}
        usedTokens={usedTokens}
        contextWindow={contextWindow}
        fullscreen={fullscreen}
      />
    </Box>
  )
}
