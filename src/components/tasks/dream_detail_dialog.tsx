import React from 'react'
import { FIGURES } from '../../constants/figures.js'
import { useElapsedTime } from '../../hooks/use_elapsed_time.js'
import { useTerminalSize } from '../../hooks/use_terminal_size.js'
import { Box } from '../../ink/components/box.js'
import { Text } from '../../ink/components/text.js'
import type { Key, KeyboardEvent } from '../../ink/events/keyboard_event.js'
import { useInput } from '../../ink/hooks/use_input.js'
import type { DreamTaskState } from '../../tasks/dream_task/dream_task.js'
import { formatDuration } from '../../utilities/format.js'
import { truncateToWidth } from '../../utilities/truncate.js'
import { Byline } from '../design_system/byline.js'
import { Dialog } from '../design_system/dialog.js'
import { KeyboardShortcutHint } from '../design_system/keyboard_shortcut_hint.js'
import { ThemedBox } from '../design_system/themed_box.js'
import { ThemedText } from '../design_system/themed_text.js'

const MAX_TURNS_SHOWN = 6
const MAX_FILES_SHOWN = 8

export type DreamDetailDialogProps = {
  task: DreamTaskState
  onDone: () => void
  onKill?: () => void
  onBack?: () => void
}

export function DreamDetailDialog({
  task,
  onDone,
  onKill,
  onBack,
}: DreamDetailDialogProps): React.ReactNode {
  const { columns } = useTerminalSize()
  const elapsedMs = useElapsedTime(
    task.startTime,
    task.status === 'running',
    1000,
  )
  const runtime = formatDuration(
    task.endTime !== undefined
      ? Math.max(0, task.endTime - task.startTime)
      : elapsedMs,
  )

  const dispatchAction = (input: string, key: Key): boolean => {
    if (key.escape || key.return || input === ' ') {
      onDone()
      return true
    }
    if (key.leftArrow && onBack) {
      onBack()
      return true
    }
    if (input === 'x' && task.status === 'running' && onKill) {
      onKill()
      return true
    }
    return false
  }

  useInput((input, key) => {
    dispatchAction(input, key)
  })

  const handleKeyDown = (e: KeyboardEvent): void => {
    if (dispatchAction(e.input, e.key)) {
      e.preventDefault()
    }
  }

  const phaseLabel =
    task.status === 'running'
      ? task.phase === 'updating'
        ? 'updating memory'
        : 'starting'
      : task.status === 'killed'
        ? 'stopped'
        : task.status

  const reviewedCount =
    task.sessionsReviewed.length > 0
      ? task.sessionsReviewed.length
      : task.sessionsReviewing
  const sessionsPart =
    reviewedCount > 0
      ? ` ${FIGURES.bullet} ${reviewedCount} ${reviewedCount === 1 ? 'session' : 'sessions'} reviewed`
      : ''

  const subtitle = `${runtime} ${FIGURES.bullet} ${phaseLabel}${sessionsPart}`

  const recentTurns = task.turns.slice(-MAX_TURNS_SHOWN)
  const earlierTurns = Math.max(0, task.turns.length - recentTurns.length)
  const filesShown = task.filesTouched.slice(0, MAX_FILES_SHOWN)
  const extraFiles = Math.max(0, task.filesTouched.length - filesShown.length)
  const maxWidth = Math.max(30, columns - 12)

  return (
    <Box flexDirection="column" tabIndex={0} autoFocus onKeyDown={handleKeyDown}>
      <Dialog
        title="Dreaming"
        subtitle={subtitle}
        borderColor="background"
        onCancel={onDone}
        width={Math.min(Math.max(48, columns - 4), 100)}
        footer={
          <Byline>
            {onBack ? (
              <KeyboardShortcutHint shortcut="←" action="go back" />
            ) : null}
            <KeyboardShortcutHint shortcut="Esc/Enter/Space" action="close" />
            {task.status === 'running' && onKill ? (
              <KeyboardShortcutHint shortcut="x" action="stop" />
            ) : null}
          </Byline>
        }
      >
        <Box flexDirection="column" gap={1}>
          {recentTurns.length > 0 ? (
            <ThemedBox
              flexDirection="column"
              borderStyle="round"
              borderDimColor
              paddingX={1}
            >
              {earlierTurns > 0 ? (
                <ThemedText dimColor>
                  {FIGURES.ellipsis} {earlierTurns} earlier{' '}
                  {earlierTurns === 1 ? 'turn' : 'turns'}
                </ThemedText>
              ) : null}
              {recentTurns.map((turn, index) => (
                <Box key={index} flexDirection="column">
                  {turn.text ? (
                    <Text>
                      {FIGURES.pointerSmall}{' '}
                      {truncateToWidth(turn.text, maxWidth)}
                    </Text>
                  ) : null}
                  {turn.toolUseCount > 0 ? (
                    <ThemedText dimColor>
                      {'  '}
                      {turn.toolUseCount}{' '}
                      {turn.toolUseCount === 1 ? 'tool use' : 'tool uses'}
                    </ThemedText>
                  ) : null}
                </Box>
              ))}
            </ThemedBox>
          ) : (
            <ThemedText dimColor>Starting memory consolidation…</ThemedText>
          )}

          {filesShown.length > 0 ? (
            <Box flexDirection="column">
              <Text bold>Files touched:</Text>
              {filesShown.map(filePath => (
                <ThemedText key={filePath} dimColor>
                  {'  '}
                  {truncateToWidth(filePath, maxWidth)}
                </ThemedText>
              ))}
              {extraFiles > 0 ? (
                <ThemedText dimColor>
                  {'  '}+{extraFiles} more
                </ThemedText>
              ) : null}
            </Box>
          ) : null}
        </Box>
      </Dialog>
    </Box>
  )
}
