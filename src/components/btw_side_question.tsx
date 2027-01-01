import React, { useEffect, useMemo, useState } from 'react'
import { DOWN_ARROW, UP_ARROW } from '../constants/figures.js'
import { useTerminalSize } from '../hooks/use_terminal_size.js'
import { Box } from '../ink/components/box.js'
import { useInput } from '../ink/hooks/use_input.js'
import type { CommandResultDisplay } from '../types/command.js'
import type { Message } from '../types/message.js'
import { errorMessage } from '../utilities/errors.js'
import {
  answerSideQuestion,
  type SideQuestionQueryFn,
} from '../utilities/side_question.js'
import { Pane } from './design_system/pane.js'
import { ThemedText } from './design_system/themed_text.js'
import { Markdown } from './markdown.js'
import { SpinnerGlyph } from './spinner/spinner_glyph.js'

const SCROLL_LINES = 3

export type BtwSideQuestionProps = {
  question: string
  messages: readonly Message[]
  model?: string
  queryFn?: SideQuestionQueryFn
  initialAnswer?: string
  onDone: (
    result?: string,
    options?: { display?: CommandResultDisplay },
  ) => void
}

/**
 * `v1`-parity `/btw` ephemeral side-question overlay:
 * - Animated `<SpinnerGlyph /> Answering...` while querying
 * - `<Markdown>` formatted answer with `↑`/`↓` scrolling
 * - Dismisses on `Space`, `Enter`, or `Esc` with `{ display: 'skip' }` so the
 *   main conversation transcript is never polluted
 */
export function BtwSideQuestion({
  question,
  messages,
  model,
  queryFn,
  initialAnswer,
  onDone,
}: BtwSideQuestionProps): React.ReactNode {
  const [response, setResponse] = useState<string | null>(initialAnswer ?? null)
  const [error, setError] = useState<string | null>(null)
  const [frame, setFrame] = useState(0)
  const [scrollLine, setScrollLine] = useState(0)
  const { rows } = useTerminalSize()
  const maxLines = Math.max(5, rows - 10)

  useEffect(() => {
    if (response !== null || error !== null) return
    const timer = setInterval(() => {
      setFrame(f => f + 1)
    }, 80)
    return () => clearInterval(timer)
  }, [error, response])

  useEffect(() => {
    if (initialAnswer !== undefined) return
    const abortController = new AbortController()
    void answerSideQuestion({
      question,
      messages,
      model,
      signal: abortController.signal,
      queryFn,
    })
      .then(res => {
        if (!abortController.signal.aborted) {
          setResponse(res.answer || 'No response received.')
        }
      })
      .catch(err => {
        if (!abortController.signal.aborted) {
          setError(errorMessage(err) || 'Failed to get response')
        }
      })
    return () => {
      abortController.abort()
    }
  }, [initialAnswer, messages, model, queryFn, question])

  const responseLines = useMemo(
    () => (response ? response.split('\n') : []),
    [response],
  )
  const maxScroll = Math.max(0, responseLines.length - maxLines)

  useInput((input, key, event) => {
    if (
      key.escape ||
      key.return ||
      input === ' ' ||
      (key.ctrl && (input === 'c' || input === 'd'))
    ) {
      onDone(undefined, { display: 'skip' })
      event.stopImmediatePropagation()
      return
    }
    if (key.upArrow || (key.ctrl && input === 'p')) {
      setScrollLine(prev => Math.max(0, prev - SCROLL_LINES))
      event.stopImmediatePropagation()
      return
    }
    if (key.downArrow || (key.ctrl && input === 'n')) {
      setScrollLine(prev => Math.min(maxScroll, prev + SCROLL_LINES))
      event.stopImmediatePropagation()
    }
  })

  const visibleMarkdown = useMemo(() => {
    if (!response) return ''
    if (responseLines.length <= maxLines) return response

    // Balance fenced code blocks if the scroll window slices mid-fence so
    // prose and fenced code never invert during scrolling.
    let openFenceHeader: string | null = null
    for (let i = 0; i < scrollLine; i++) {
      const trimmed = (responseLines[i] ?? '').trimStart()
      if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
        if (openFenceHeader === null) {
          openFenceHeader = trimmed
        } else if (trimmed.startsWith(openFenceHeader.slice(0, 3))) {
          openFenceHeader = null
        }
      }
    }

    const slice = responseLines.slice(scrollLine, scrollLine + maxLines)
    let windowFence: string | null = openFenceHeader
    for (const line of slice) {
      const trimmed = line.trimStart()
      if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
        if (windowFence === null) {
          windowFence = trimmed
        } else if (trimmed.startsWith(windowFence.slice(0, 3))) {
          windowFence = null
        }
      }
    }

    const prefix = openFenceHeader ? `${openFenceHeader}\n` : ''
    const suffix = windowFence ? `\n${windowFence.slice(0, 3)}` : ''
    return `${prefix}${slice.join('\n')}${suffix}`
  }, [maxLines, response, responseLines, scrollLine])

  return (
    <Pane color="warning">
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="row">
          <ThemedText color="warning" bold>
            /btw{' '}
          </ThemedText>
          <ThemedText dimColor>{question}</ThemedText>
        </Box>

        <Box flexDirection="column" marginLeft={2}>
          {error ? (
            <ThemedText color="error">{error}</ThemedText>
          ) : response !== null ? (
            <Markdown>{visibleMarkdown}</Markdown>
          ) : (
            <Box flexDirection="row">
              <SpinnerGlyph frame={frame} messageColor="warning" />
              <ThemedText color="warning">Answering...</ThemedText>
            </Box>
          )}
        </Box>

        {response !== null || error !== null ? (
          <ThemedText dimColor>
            {maxScroll > 0 ? `${UP_ARROW}/${DOWN_ARROW} to scroll · ` : ''}
            Space, Enter, or Escape to dismiss
          </ThemedText>
        ) : (
          <ThemedText dimColor>Escape to cancel</ThemedText>
        )}
      </Box>
    </Pane>
  )
}
