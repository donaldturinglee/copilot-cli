import React, { useEffect, useMemo, useRef } from 'react'
import { Box } from '../../ink/components/box.js'
import { ThemedText } from '../design_system/themed_text.js'
import {
  truncateShellOutputLines,
  useExpandShellOutput,
} from './expand_shell_output_context.js'
import { OutputLine } from './output_line.js'
import { ShellTimeDisplay } from './shell_time_display.js'

export type ShellOutputLineEntry =
  | string
  | {
      text: string
      isStderr?: boolean
    }

type NormalizedShellLine = {
  text: string
  isStderr: boolean
}

function normalizeShellLine(item: ShellOutputLineEntry): NormalizedShellLine {
  if (typeof item === 'string') {
    return { text: item, isStderr: false }
  }
  return {
    text: item.text,
    isStderr: Boolean(item.isStderr),
  }
}

export type ShellProgressMessageProps = {
  command: string
  lines: readonly ShellOutputLineEntry[]
  startTimeMs: number
  endTimeMs?: number
  nowMs?: number
  isRunning: boolean
  exitCode?: number | null
  maxCollapsedLines?: number
  showLineNumbers?: boolean
}

export function ShellProgressMessage({
  command,
  lines,
  startTimeMs,
  endTimeMs,
  nowMs,
  isRunning,
  exitCode,
  maxCollapsedLines = 6,
  showLineNumbers = true,
}: ShellProgressMessageProps): React.ReactNode {
  const { isExpanded } = useExpandShellOutput()
  const finishedAtRef = useRef<number | undefined>(undefined)

  useEffect(() => {
    if (isRunning) {
      finishedAtRef.current = undefined
    } else if (finishedAtRef.current === undefined) {
      finishedAtRef.current = endTimeMs ?? nowMs ?? Date.now()
    }
  }, [isRunning, endTimeMs, nowMs])

  const effectiveEndTimeMs = isRunning
    ? undefined
    : (endTimeMs ?? nowMs ?? finishedAtRef.current ?? Date.now())

  const normalizedLines = useMemo(
    () => lines.map(normalizeShellLine),
    [lines],
  )

  const truncated = useMemo(
    () =>
      truncateShellOutputLines(
        normalizedLines.map(l => l.text),
        maxCollapsedLines,
      ),
    [normalizedLines, maxCollapsedLines],
  )

  const failed = !isRunning && exitCode !== undefined && exitCode !== null && exitCode !== 0
  const statusIcon = isRunning ? '●' : failed ? '✗' : '✓'
  const statusColor = isRunning ? 'suggestion' : failed ? 'error' : 'success'

  return (
    <Box flexDirection="column">
      <Box flexDirection="row" gap={1}>
        <ThemedText bold color={statusColor}>
          {statusIcon}
        </ThemedText>
        <ThemedText bold>$ {command}</ThemedText>
        <ShellTimeDisplay
          startTimeMs={startTimeMs}
          endTimeMs={effectiveEndTimeMs}
          nowMs={nowMs}
        />
        {!isRunning && exitCode !== undefined && exitCode !== null ? (
          <ThemedText color={failed ? 'error' : 'inactive'} dimColor={!failed}>
            (exit {exitCode})
          </ThemedText>
        ) : null}
      </Box>

      {normalizedLines.length === 0 ? (
        <Box marginLeft={2}>
          <ThemedText dimColor>
            {isRunning ? 'Running…' : '(no output)'}
          </ThemedText>
        </Box>
      ) : isExpanded || truncated.hiddenCount === 0 ? (
        <Box flexDirection="column" marginLeft={2}>
          {normalizedLines.map((entry, idx) => (
            <OutputLine
              key={idx}
              line={entry.text}
              isStderr={entry.isStderr}
              lineNumber={showLineNumbers ? idx + 1 : undefined}
            />
          ))}
        </Box>
      ) : (
        <Box flexDirection="column" marginLeft={2}>
          {truncated.head.map((text, idx) => {
            const source = normalizedLines[idx]
            return (
              <OutputLine
                key={`head-${idx}`}
                line={text}
                isStderr={source?.isStderr ?? false}
                lineNumber={showLineNumbers ? idx + 1 : undefined}
              />
            )
          })}
          <ThemedText color="suggestion" dimColor>
            … {truncated.hiddenCount} lines hidden (expand to view all)
          </ThemedText>
          {truncated.tail.map((text, idx) => {
            const originalIndex =
              normalizedLines.length - truncated.tail.length + idx
            const source = normalizedLines[originalIndex]
            return (
              <OutputLine
                key={`tail-${originalIndex}`}
                line={text}
                isStderr={source?.isStderr ?? false}
                lineNumber={showLineNumbers ? originalIndex + 1 : undefined}
              />
            )
          })}
        </Box>
      )}
    </Box>
  )
}
