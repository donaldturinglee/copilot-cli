import React, { useState } from 'react'
import { FIGURES } from '../../constants/figures.js'
import { useElapsedTime } from '../../hooks/use_elapsed_time.js'
import { useTerminalSize } from '../../hooks/use_terminal_size.js'
import { Box } from '../../ink/components/box.js'
import { Text } from '../../ink/components/text.js'
import type { Key, KeyboardEvent } from '../../ink/events/keyboard_event.js'
import { useInput } from '../../ink/hooks/use_input.js'
import type { RemoteAgentTaskState } from '../../tasks/types.js'
import type { ToolUseContext } from '../../tool.js'
import type { Message } from '../../types/message.js'
import { openBrowser } from '../../utilities/browser.js'
import { formatDuration } from '../../utilities/format.js'
import { truncateToWidth } from '../../utilities/truncate.js'
import { Byline } from '../design_system/byline.js'
import { Dialog } from '../design_system/dialog.js'
import { KeyboardShortcutHint } from '../design_system/keyboard_shortcut_hint.js'
import { ThemedBox } from '../design_system/themed_box.js'
import { ThemedText } from '../design_system/themed_text.js'
import { formatReviewStageCounts } from './remote_session_progress.js'

const MAX_LOG_LINES = 5

export function getRemoteTaskSessionUrl(sessionId: string): string {
  const configuredBase = process.env.COPILOT_REMOTE_SESSION_BASE_URL?.trim()
  if (configuredBase) {
    return `${configuredBase.replace(/\/+$/, '')}/${encodeURIComponent(sessionId)}`
  }
  return `copilot://session/${encodeURIComponent(sessionId)}`
}

export function formatToolUseSummary(log: readonly Message[]): string {
  let toolCount = 0
  let lastText = ''

  for (const msg of log) {
    if (msg.type === 'assistant') {
      const content = msg.message.content
      if (Array.isArray(content)) {
        for (const block of content) {
          if (typeof block === 'object' && block !== null && 'type' in block) {
            if (block.type === 'tool_use') {
              toolCount++
            } else if (block.type === 'text' && 'text' in block) {
              const trimmed = String(block.text).trim()
              if (trimmed) {
                lastText = trimmed
              }
            }
          }
        }
      }
    }
  }

  if (toolCount > 0 && lastText) {
    return `${toolCount} ${toolCount === 1 ? 'tool use' : 'tool uses'} ${FIGURES.bullet} ${lastText}`
  }
  if (toolCount > 0) {
    return `${toolCount} ${toolCount === 1 ? 'tool use' : 'tool uses'}`
  }
  return lastText || 'Waiting for session updates…'
}

export type RemoteSessionDetailDialogProps = {
  session: RemoteAgentTaskState
  onDone: () => void
  toolUseContext?: ToolUseContext
  onBack?: () => void
  onKill?: () => void
}

export function RemoteSessionDetailDialog({
  session,
  onDone,
  onBack,
  onKill,
}: RemoteSessionDetailDialogProps): React.ReactNode {
  const { columns } = useTerminalSize()
  const [browserMessage, setBrowserMessage] = useState<string | null>(null)

  const elapsedMs = useElapsedTime(
    session.startTime,
    session.status === 'running',
    1000,
  )
  const runtime = formatDuration(
    session.endTime !== undefined
      ? Math.max(0, session.endTime - session.startTime)
      : elapsedMs,
  )

  const sessionUrl = session.prUrl ?? getRemoteTaskSessionUrl(session.sessionId)

  const dispatchAction = (input: string, key: Key): boolean => {
    if (key.escape) {
      ;(onBack ?? onDone)()
      return true
    }
    if (key.return || input === ' ') {
      onDone()
      return true
    }
    if (key.leftArrow && onBack) {
      onBack()
      return true
    }
    if (input === 'o') {
      void openBrowser(sessionUrl).then(opened => {
        setBrowserMessage(
          opened ? 'Opened in browser' : `URL: ${sessionUrl}`,
        )
      })
      return true
    }
    if (input === 'x' && session.status === 'running' && onKill) {
      onKill()
      return true
    }
    return false
  }

  useInput((input, key, event) => {
    if (dispatchAction(input, key)) {
      event.stopImmediatePropagation()
    }
  })

  const title = session.isUltraplan
    ? `Ultraplan › ${session.title || session.description}`
    : session.isRemoteReview
      ? `Remote review › ${session.title || session.description}`
      : `Remote session › ${session.title || session.description}`

  const statusText = session.isRemoteReview && session.reviewProgress
    ? formatReviewStageCounts(session.reviewProgress)
    : session.isUltraplan && session.ultraplanPhase
      ? `${session.status} (${session.ultraplanPhase.replace('_', ' ')})`
      : session.status

  const subtitle = `${runtime} ${FIGURES.bullet} ${statusText}`
  const maxWidth = Math.max(30, columns - 12)
  const summaryLine = formatToolUseSummary(session.log)

  return (
    <Box flexDirection="column">
      <Dialog
        title={title}
        subtitle={subtitle}
        borderColor="background"
        onCancel={onBack ?? onDone}
        isCancelActive={false}
        width={Math.min(Math.max(48, columns - 4), 100)}
        footer={
          <Byline>
            {onBack ? (
              <KeyboardShortcutHint shortcut="←" action="go back" />
            ) : null}
            <KeyboardShortcutHint shortcut="Esc/Enter/Space" action="close" />
            <KeyboardShortcutHint shortcut="o" action="open in browser" />
            {session.status === 'running' && onKill ? (
              <KeyboardShortcutHint shortcut="x" action="stop" />
            ) : null}
          </Byline>
        }
      >
        <Box flexDirection="column" gap={1}>
          <Box flexDirection="column">
            <Text>
              <Text bold>Session ID:</Text> {session.sessionId}
            </Text>
            {session.repoName ? (
              <Text>
                <Text bold>Repository:</Text> {session.repoName}
              </Text>
            ) : null}
            <ThemedText dimColor>{sessionUrl}</ThemedText>
          </Box>

          {session.todoList.length > 0 ? (
            <Box flexDirection="column">
              <Text bold>Tasks</Text>
              {session.todoList.slice(0, MAX_LOG_LINES).map((todo, idx) => {
                const icon =
                  todo.status === 'completed'
                    ? FIGURES.tick
                    : todo.status === 'in_progress'
                      ? FIGURES.squareSmallFilled
                      : '◻'
                return (
                  <Text key={idx}>
                    {icon} {truncateToWidth(todo.content, maxWidth)}
                  </Text>
                )
              })}
            </Box>
          ) : null}

          <Box flexDirection="column">
            <Text bold>Activity</Text>
            <ThemedBox borderStyle="round" borderDimColor paddingX={1}>
              <Text wrap="wrap">{truncateToWidth(summaryLine, maxWidth)}</Text>
            </ThemedBox>
          </Box>

          {browserMessage ? (
            <ThemedText color="suggestion">{browserMessage}</ThemedText>
          ) : null}
        </Box>
      </Dialog>
    </Box>
  )
}
