import React from 'react'
import { PAUSE_ICON } from '../../constants/figures.js'
import { useTerminalSize } from '../../hooks/use_terminal_size.js'
import { Box } from '../../ink/components/box.js'
import { useShortcutDisplay } from '../../keybindings/use_shortcut_display.js'
import { useAppState } from '../../state/app_state.js'
import { isBackgroundTask, type TaskState } from '../../tasks/types.js'
import type { PermissionMode } from '../../types/permissions.js'
import type { VimMode } from '../../vim/types.js'
import { Byline } from '../design_system/byline.js'
import type { ThemeColorKey } from '../design_system/color.js'
import { KeyboardShortcutHint } from '../design_system/keyboard_shortcut_hint.js'
import { ThemedText } from '../design_system/themed_text.js'
import { BackgroundTaskStatus } from '../tasks/background_task_status.js'
import { shouldHideTasksFooter } from '../tasks/task_status_utils.js'
import type { PromptInputVisualMode } from './prompt_input_mode_indicator.js'

const FOOTER_AGENT_COLOR_MAP: Record<string, ThemeColorKey> = {
  red: 'red_FOR_SUBAGENTS_ONLY',
  blue: 'blue_FOR_SUBAGENTS_ONLY',
  green: 'green_FOR_SUBAGENTS_ONLY',
  yellow: 'yellow_FOR_SUBAGENTS_ONLY',
  purple: 'purple_FOR_SUBAGENTS_ONLY',
  orange: 'orange_FOR_SUBAGENTS_ONLY',
  pink: 'pink_FOR_SUBAGENTS_ONLY',
  cyan: 'cyan_FOR_SUBAGENTS_ONLY',
}

function getPermissionModeVisual(mode: PermissionMode): {
  symbol: string
  title: string
  color: ThemeColorKey
} | null {
  switch (mode) {
    case 'default':
      return null
    case 'plan':
      return { symbol: PAUSE_ICON, title: 'plan mode', color: 'planMode' }
    case 'acceptEdits':
      return { symbol: '⏵⏵', title: 'accept edits', color: 'autoAccept' }
    case 'bypassPermissions':
      return { symbol: '⏵⏵', title: 'bypass permissions', color: 'error' }
    case 'dontAsk':
      return { symbol: '⏵⏵', title: "don't ask", color: 'error' }
    case 'auto':
      return { symbol: '⏵⏵', title: 'auto mode', color: 'warning' }
    default:
      return null
  }
}

export type PromptInputFooterLeftSideProps = {
  exitMessage?: { show: boolean; key?: string }
  vimEnabled?: boolean
  vimMode?: VimMode
  mode: PromptInputVisualMode
  permissionMode: PermissionMode
  suppressHint: boolean
  isLoading: boolean
  isPasting?: boolean
}

export function PromptInputFooterLeftSide({
  exitMessage,
  vimEnabled = false,
  vimMode,
  mode,
  permissionMode,
  suppressHint,
  isLoading,
  isPasting = false,
}: PromptInputFooterLeftSideProps): React.ReactNode {
  const { columns } = useTerminalSize()
  const rawTasks = useAppState(s => s.tasks) as Record<string, TaskState>
  const expandedView = useAppState(s => s.expandedView)
  const rawAgentCtx = useAppState(s => s.standaloneAgentContext) as
    | { name?: string; color?: string }
    | undefined
  const sessionName = rawAgentCtx?.name?.trim() || undefined
  const sessionColorKey: ThemeColorKey | undefined = rawAgentCtx?.color
    ? FOOTER_AGENT_COLOR_MAP[rawAgentCtx.color]
    : undefined
  const modeCycleShortcut = useShortcutDisplay(
    'chat:cycleMode',
    'Chat',
    'shift+tab',
  )
  const escShortcut = useShortcutDisplay(
    'chat:cancel',
    'Chat',
    'esc',
  ).toLowerCase()

  if (exitMessage?.show) {
    return (
      <ThemedText dimColor>
        Press {exitMessage.key ?? 'Ctrl-C'} again to exit
      </ThemedText>
    )
  }
  if (isPasting) {
    return <ThemedText dimColor>Pasting text…</ThemedText>
  }
  if (mode === 'bash') {
    return <ThemedText color="bashBorder">! for bash mode</ThemedText>
  }

  const showVimInsert = vimEnabled && vimMode === 'INSERT'
  const showVimNormal = vimEnabled && vimMode === 'NORMAL'
  const showHint = !suppressHint && !showVimInsert

  const runningBgTasks = Object.values(rawTasks).filter(t =>
    isBackgroundTask(t),
  )
  const hasBackgroundTasks = runningBgTasks.length > 0
  const showSpinnerTree = expandedView === 'teammates'
  const tasksPart =
    hasBackgroundTasks &&
    !shouldHideTasksFooter(rawTasks, { showSpinnerTree }) ? (
      <BackgroundTaskStatus />
    ) : null

  const modeVisual = getPermissionModeVisual(permissionMode)
  const shouldShowModeHint =
    (modeVisual ? 1 : 0) + (hasBackgroundTasks ? 1 : 0) < 2 && columns >= 68

  const modePart = modeVisual ? (
    <ThemedText color={modeVisual.color}>
      {modeVisual.symbol} {modeVisual.title} on
      {shouldShowModeHint ? (
        <ThemedText dimColor>
          {' '}
          <KeyboardShortcutHint
            shortcut={modeCycleShortcut}
            action="cycle"
            parens={true}
          />
        </ThemedText>
      ) : null}
    </ThemedText>
  ) : null

  const parts: React.ReactNode[] = []
  if (isLoading && showHint) {
    parts.push(
      <ThemedText dimColor key="esc-interrupt">
        <KeyboardShortcutHint shortcut={escShortcut} action="interrupt" />
      </ThemedText>,
    )
  }

  if (parts.length === 0 && !tasksPart && !modePart && showHint) {
    parts.push(
      <ThemedText dimColor key="shortcuts-hint">
        ? for shortcuts
      </ThemedText>,
    )
  }

  const sessionBadgePart = sessionName ? (
    <ThemedText color={sessionColorKey ?? 'claude'} bold>
      [{sessionName}]
    </ThemedText>
  ) : null

  return (
    <Box justifyContent="flex-start" height={1} overflow="hidden">
      {showVimInsert ? (
        <ThemedText dimColor>-- INSERT -- </ThemedText>
      ) : showVimNormal ? (
        <ThemedText dimColor>-- NORMAL -- </ThemedText>
      ) : null}
      {sessionBadgePart ? (
        <Box flexShrink={0}>
          {sessionBadgePart}
          {modePart || tasksPart || parts.length > 0 ? (
            <ThemedText dimColor> · </ThemedText>
          ) : null}
        </Box>
      ) : null}
      {modePart ? (
        <Box flexShrink={0}>
          {modePart}
          {tasksPart || parts.length > 0 ? (
            <ThemedText dimColor> · </ThemedText>
          ) : null}
        </Box>
      ) : null}
      {tasksPart ? (
        <Box flexShrink={0}>
          {tasksPart}
          {parts.length > 0 ? <ThemedText dimColor> · </ThemedText> : null}
        </Box>
      ) : null}
      {parts.length > 0 ? (
        <Box overflow="hidden">
          <Byline>{parts}</Byline>
        </Box>
      ) : null}
    </Box>
  )
}
