import React, { useEffect, useState } from 'react'
import { Box } from '../../ink/components/box.js'
import { Text } from '../../ink/components/text.js'
import type { Key, KeyboardEvent } from '../../ink/events/keyboard_event.js'
import { useInput } from '../../ink/hooks/use_input.js'
import { useElapsedTime } from '../../hooks/use_elapsed_time.js'
import { useTerminalSize } from '../../hooks/use_terminal_size.js'
import type {
  LocalShellTaskState,
  MonitorMcpTaskState,
} from '../../tasks/types.js'
import { formatDuration } from '../../utilities/format.js'
import { getTaskOutput } from '../../utilities/task/disk_output.js'
import { formatTaskOutput } from '../../utilities/task/output_formatting.js'
import { truncateToWidth } from '../../utilities/truncate.js'
import { Byline } from '../design_system/byline.js'
import { Dialog } from '../design_system/dialog.js'
import { KeyboardShortcutHint } from '../design_system/keyboard_shortcut_hint.js'
import { ThemedBox } from '../design_system/themed_box.js'
import { ThemedText } from '../design_system/themed_text.js'

const SHELL_DETAIL_TAIL_BYTES = 8192
const MAX_VISIBLE_LINES = 10

export type ShellDetailDialogProps = {
  shell: LocalShellTaskState | MonitorMcpTaskState
  onDone: () => void
  onKillShell?: () => void
  onBack?: () => void
}

function formatTruncatedMultiline(
  content: string,
  maxWidth: number,
): { displayedLines: string; remainingLines: number } {
  const safeWidth = Math.max(12, maxWidth)
  const rawLines = content.replace(/\r\n/g, '\n').split('\n')
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === '') {
    rawLines.pop()
  }
  const totalLines = rawLines.length
  const visibleSlice = rawLines.slice(-MAX_VISIBLE_LINES)
  const remainingLines = Math.max(0, totalLines - visibleSlice.length)
  const displayedLines = visibleSlice
    .map(line => truncateToWidth(line, safeWidth))
    .join('\n')
  return { displayedLines, remainingLines }
}

export function ShellDetailDialog({
  shell,
  onDone,
  onKillShell,
  onBack,
}: ShellDetailDialogProps): React.ReactNode {
  const { columns } = useTerminalSize()
  const [tickCount, setTickCount] = useState(0)
  const [outputState, setOutputState] = useState<{
    content: string
    wasTruncated: boolean
  }>({ content: '', wasTruncated: false })

  const endTime = shell.endTime
  const elapsedMs = useElapsedTime(
    shell.startTime,
    shell.status === 'running',
    1000,
  )
  const runtime = formatDuration(
    endTime !== undefined ? Math.max(0, endTime - shell.startTime) : elapsedMs,
  )

  useEffect(() => {
    if (shell.status !== 'running') {
      return
    }
    const interval = setInterval(() => {
      setTickCount(prev => prev + 1)
    }, 1000)
    return () => clearInterval(interval)
  }, [shell.status])

  useEffect(() => {
    let cancelled = false
    void getTaskOutput(shell.id, SHELL_DETAIL_TAIL_BYTES).then(raw => {
      if (cancelled) {
        return
      }
      setOutputState(formatTaskOutput(raw, shell.id))
    })
    return () => {
      cancelled = true
    }
  }, [shell.id, shell.status, tickCount])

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
    if (input === 'x' && shell.status === 'running' && onKillShell) {
      onKillShell()
      return true
    }
    return false
  }

  useInput((input, key, event) => {
    if (dispatchAction(input, key)) {
      event.stopImmediatePropagation()
    }
  })

  const isMonitor =
    shell.type === 'monitor_mcp' ||
    (shell.type === 'local_bash' && shell.kind === 'monitor')
  const title = isMonitor ? 'Monitor details' : 'Shell details'

  const exitCode =
    shell.type === 'local_bash' ? shell.result?.code : undefined
  const statusDetail =
    shell.status === 'completed' || shell.status === 'failed'
      ? exitCode !== undefined
        ? `${shell.status} (exit code ${exitCode})`
        : shell.status
      : shell.status

  const maxLineWidth = Math.max(20, columns - 12)
  const { displayedLines, remainingLines } = outputState.content
    ? formatTruncatedMultiline(outputState.content, maxLineWidth)
    : { displayedLines: '', remainingLines: 0 }

  return (
    <Box flexDirection="column">
      <Dialog
        title={title}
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
            {shell.status === 'running' && onKillShell ? (
              <KeyboardShortcutHint
                shortcut="x"
                action={isMonitor ? 'stop monitor' : 'stop'}
              />
            ) : null}
          </Byline>
        }
      >
        <Box flexDirection="column" gap={1}>
          <Box flexDirection="column">
            <Text>
              <Text bold>Status:</Text> {statusDetail}
            </Text>
            <Text>
              <Text bold>Runtime:</Text> {runtime}
            </Text>
            <Text wrap="wrap">
              <Text bold>Command:</Text>{' '}
              {truncateToWidth(shell.command, Math.max(24, columns - 16))}
            </Text>
          </Box>

          <Box flexDirection="column">
            <Text bold>{isMonitor ? 'Events:' : 'Output:'}</Text>
            {displayedLines ? (
              <>
                <ThemedBox borderStyle="round" borderDimColor paddingX={1}>
                  <Text>{displayedLines}</Text>
                </ThemedBox>
                <ThemedText dimColor>
                  {remainingLines > 0
                    ? isMonitor
                      ? `Showing last ${MAX_VISIBLE_LINES} lines (${remainingLines} earlier lines)`
                      : `Showing last ${MAX_VISIBLE_LINES} of ${remainingLines + MAX_VISIBLE_LINES} lines`
                    : `Showing ${displayedLines.split('\n').length} lines`}
                </ThemedText>
              </>
            ) : (
              <ThemedText dimColor>
                {isMonitor ? 'No events yet' : 'No output available'}
              </ThemedText>
            )}
          </Box>
        </Box>
      </Dialog>
    </Box>
  )
}
