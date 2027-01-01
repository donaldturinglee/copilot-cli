import React, { useMemo, useState } from 'react'
import { getSessionId } from '../bootstrap/state.js'
import { FIGURES, TEARDROP_ASTERISK } from '../constants/figures.js'
import { getSpinnerVerbs } from '../constants/spinner_verbs.js'
import { Box } from '../ink/components/box.js'
import { Text } from '../ink/components/text.js'
import { useAnimationFrame } from '../ink/hooks/use_animation_frame.js'
import { stringWidth } from '../ink/string_width.js'
import { useOptionalAppState } from '../state/app_state.js'
import type { TaskState } from '../tasks/types.js'
import { Byline } from './design_system/byline.js'
import type { ThemeColorKey } from './design_system/color.js'
import { ThemedText } from './design_system/themed_text.js'
import { MessageResponse } from './message_response.js'
import { GlimmerMessage } from './spinner/glimmer_message.js'
import { SpinnerGlyph } from './spinner/spinner_glyph.js'
import { TeammateSpinnerTree } from './spinner/teammate_spinner_tree.js'
import {
  SPINNER_FRAME_INTERVAL_MS,
  SPINNER_STALL_THRESHOLD_MS,
  type SpinnerMode,
} from './spinner/types.js'
import { interpolateColor, toRGBColor } from './spinner/utils.js'

export type { SpinnerMode } from './spinner/types.js'

const BASE_GLYPHS = ['·', '✢', '✳', '✶', TEARDROP_ASTERISK, '✽']
export const SPINNER_FRAMES = [
  ...BASE_GLYPHS,
  ...[...BASE_GLYPHS].reverse().slice(1, -1),
]

const THINKING_INACTIVE = { r: 153, g: 153, b: 153 }
const THINKING_INACTIVE_SHIMMER = { r: 185, g: 185, b: 185 }
const THINKING_DELAY_MS = 3000
const THINKING_GLOW_PERIOD_S = 2

export type SpinnerProps = {
  mode?: SpinnerMode
  message?: string
  /** Timestamp (ms) when current operation started. */
  startTimeMs?: number
  /** Timestamp (ms) of last stream progress event; stalls after 3000ms trigger reddening. */
  lastActivityAtMs?: number
  /** Optional explicit "now" override for deterministic tests. */
  nowMs?: number
  tokenCount?: number
  /** `'thinking'` while streaming thinking deltas, or elapsed ms once thinking completed. */
  thinkingStatus?: 'thinking' | number | null
  tip?: string | null
  reducedMotion?: boolean
  overrideColor?: ThemeColorKey
  shimmerColor?: ThemeColorKey
  suffix?: string
}

/**
 * Compute stall reddening intensity in `[0, 1]` once elapsed time since
 * `lastActivityAtMs` exceeds 3000ms.
 */
export function computeStallIntensity(
  nowMs: number,
  lastActivityAtMs: number | undefined,
  mode: SpinnerMode,
): number {
  if (mode === 'stalled') return 1
  if (mode === 'tool-use') return 0
  if (lastActivityAtMs === undefined) return 0
  const silentMs = nowMs - lastActivityAtMs
  if (silentMs < SPINNER_STALL_THRESHOLD_MS) return 0
  return Math.min(1, (silentMs - SPINNER_STALL_THRESHOLD_MS) / 1000)
}

function formatElapsed(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000))
  if (sec < 60) return `${sec}s`
  const min = Math.floor(sec / 60)
  const rem = sec % 60
  return `${min}m ${rem}s`
}

function pickRandomVerb(
  customConfig?: { mode?: 'replace' | 'append'; verbs?: readonly string[] },
): string {
  const verbs = getSpinnerVerbs(customConfig)
  if (verbs.length === 0) return 'Working'
  const idx = Math.floor(Math.random() * verbs.length)
  return verbs[idx] ?? verbs[0] ?? 'Working'
}

/**
 * 1:1 `v1` 20Hz animated spinner featuring:
 * - Ping-pong `SpinnerGlyph` + grapheme-width RGB `GlimmerMessage` wave shimmer
 * - Smooth RGB transition to `rgb(171,43,63)` after 3s stream stall
 * - `v1` status byline `(Xs · ↓ N tokens · thought for Ys)` / glowing `(thinking)`
 * - Indented `  ⎿  Tip: ...` row and `<TeammateSpinnerTree />` when active
 */
export function Spinner({
  mode = 'thinking',
  message,
  startTimeMs,
  lastActivityAtMs,
  nowMs,
  tokenCount,
  thinkingStatus = null,
  tip: propTip,
  reducedMotion = false,
  overrideColor,
  shimmerColor = 'claudeShimmer',
  suffix,
}: SpinnerProps): React.ReactNode {
  const liveNow = useAnimationFrame(
    SPINNER_FRAME_INTERVAL_MS,
    nowMs === undefined && !reducedMotion,
  )
  const now = nowMs ?? liveNow
  const customVerbsSetting = useOptionalAppState(
    s =>
      (
        s.settings as {
          spinnerVerbs?: {
            mode?: 'replace' | 'append'
            verbs?: readonly string[]
          }
        }
      ).spinnerVerbs,
  )
  const [randomVerb] = useState(() => pickRandomVerb(customVerbsSetting))

  const rawTasks = (useOptionalAppState(s => s.tasks) ?? {}) as Record<
    string,
    TaskState
  >
  const rawTodos = useOptionalAppState(s => s.todos)
  const showSpinnerTree =
    useOptionalAppState(s => s.expandedView === 'teammates') ?? false
  const stateSpinnerTip = useOptionalAppState(s => s.spinnerTip)
  const spinnerTipsEnabled =
    useOptionalAppState(s => s.settings.spinnerTipsEnabled !== false) ?? true
  const viewingAgentTaskId = useOptionalAppState(s => s.viewingAgentTaskId)
  const selectedIpAgentIndex = useOptionalAppState(s => s.selectedIpAgentIndex)
  const isSelectingAgent =
    useOptionalAppState(s => s.viewSelectionMode === 'selecting-agent') ?? false
  const spinnerTip = propTip !== undefined ? propTip : stateSpinnerTip

  const { activeTodoVerb, nextPendingTodo } = useMemo(() => {
    if (!rawTodos) return { activeTodoVerb: null, nextPendingTodo: null }
    const list = rawTodos[getSessionId()] ?? Object.values(rawTodos)[0] ?? []
    const active = list.find(t => t.status === 'in_progress')
    const pending = list.find(t => t.status === 'pending')
    const rawActive = active ? (active.activeForm || active.content).trim() : ''
    const formattedActive = rawActive
      ? rawActive.endsWith('…') || rawActive.endsWith('...')
        ? rawActive
        : `${rawActive}…`
      : null
    return {
      activeTodoVerb: formattedActive,
      nextPendingTodo: pending ? pending.content.trim() : null,
    }
  }, [rawTodos])

  const verb = useMemo(() => {
    if (message) return message
    if (activeTodoVerb) return activeTodoVerb
    return `${randomVerb}…`
  }, [message, activeTodoVerb, randomVerb])

  const verbWidth = useMemo(() => stringWidth(verb), [verb])
  const frame = reducedMotion ? 0 : Math.floor(now / 120)

  const stalledIntensity = overrideColor
    ? 0
    : computeStallIntensity(now, lastActivityAtMs, mode)
  const isStalled = stalledIntensity > 0

  const baseColor: ThemeColorKey =
    overrideColor ?? (mode === 'tool-use' ? 'claude' : 'claude')

  const glimmerSpeed = mode === 'requesting' ? 50 : 200
  const cycleLength = verbWidth + 16
  const cyclePos = Math.floor(now / glimmerSpeed)
  const glimmerIndex =
    reducedMotion || isStalled
      ? -100
      : mode === 'requesting'
        ? (cyclePos % cycleLength) - 8
        : verbWidth + 8 - (cyclePos % cycleLength)

  const flashOpacity =
    reducedMotion || mode !== 'tool-use'
      ? 0
      : (Math.sin((now / 1000) * Math.PI) + 1) / 2

  const elapsedMs =
    startTimeMs !== undefined ? Math.max(0, now - startTimeMs) : undefined
  const elapsedPart =
    elapsedMs !== undefined && elapsedMs >= 1000
      ? formatElapsed(elapsedMs)
      : null
  const tokenFormatted =
    tokenCount !== undefined && tokenCount > 0
      ? tokenCount.toLocaleString()
      : null
  const arrowGlyph =
    mode === 'requesting' ? FIGURES.arrowUp : FIGURES.arrowDown

  const thinkingText =
    thinkingStatus === 'thinking'
      ? 'thinking'
      : typeof thinkingStatus === 'number' && thinkingStatus > 0
        ? `thought for ${Math.max(1, Math.round(thinkingStatus / 1000))}s`
        : null

  const thinkingOnly =
    Boolean(thinkingText) &&
    thinkingStatus === 'thinking' &&
    !suffix &&
    !tokenFormatted &&
    (elapsedMs === undefined || elapsedMs < 30_000)

  const thinkingElapsedSec =
    ((elapsedMs ?? now) - THINKING_DELAY_MS) / 1000
  const thinkingOpacity =
    (elapsedMs ?? now) < THINKING_DELAY_MS
      ? 0
      : (Math.sin((thinkingElapsedSec * Math.PI * 2) / THINKING_GLOW_PERIOD_S) +
          1) /
        2
  const thinkingGlowRgb = toRGBColor(
    interpolateColor(
      THINKING_INACTIVE,
      THINKING_INACTIVE_SHIMMER,
      thinkingOpacity,
    ),
  )

  const statusParts: React.ReactNode[] = []
  if (suffix) {
    statusParts.push(
      <ThemedText dimColor key="suffix">
        {suffix}
      </ThemedText>,
    )
  }
  if (!thinkingOnly && elapsedPart) {
    statusParts.push(
      <ThemedText dimColor key="elapsed">
        {elapsedPart}
      </ThemedText>,
    )
  }
  if (tokenFormatted) {
    statusParts.push(
      <ThemedText dimColor key="tokens">
        {arrowGlyph} {tokenFormatted} tokens
      </ThemedText>,
    )
  }
  if (thinkingText) {
    statusParts.push(
      thinkingStatus === 'thinking' && !reducedMotion ? (
        <Text key="thinking" color={thinkingGlowRgb}>
          {thinkingOnly ? `(${thinkingText})` : thinkingText}
        </Text>
      ) : (
        <ThemedText dimColor key="thinking">
          {thinkingText}
        </ThemedText>
      ),
    )
  }

  const effectiveTip =
    spinnerTip ??
    (elapsedMs !== undefined && elapsedMs > 30_000 && spinnerTipsEnabled
      ? 'Use /btw to ask a quick side question without interrupting current work'
      : undefined)

  return (
    <Box flexDirection="column" width="100%" alignItems="flex-start">
      <Box flexDirection="row" flexWrap="wrap" width="100%">
        <SpinnerGlyph
          frame={frame}
          messageColor={baseColor}
          stalledIntensity={stalledIntensity}
          reducedMotion={reducedMotion}
          time={now}
        />
        <GlimmerMessage
          message={verb}
          mode={mode}
          messageColor={baseColor}
          glimmerIndex={glimmerIndex}
          flashOpacity={flashOpacity}
          shimmerColor={shimmerColor}
          stalledIntensity={stalledIntensity}
        />
        {statusParts.length > 0 ? (
          thinkingOnly ? (
            <Byline>{statusParts}</Byline>
          ) : (
            <Box flexDirection="row">
              <ThemedText dimColor>(</ThemedText>
              <Byline>{statusParts}</Byline>
              <ThemedText dimColor>)</ThemedText>
            </Box>
          )
        ) : null}
      </Box>

      {showSpinnerTree ? (
        <TeammateSpinnerTree
          tasks={rawTasks}
          viewingAgentTaskId={viewingAgentTaskId}
          selectedIndex={selectedIpAgentIndex}
          isInSelectionMode={isSelectingAgent}
          leaderVerb={randomVerb}
          leaderTokenCount={tokenCount}
        />
      ) : effectiveTip ? (
        <Box width="100%" flexDirection="column">
          <MessageResponse>
            <ThemedText dimColor>Tip: {effectiveTip}</ThemedText>
          </MessageResponse>
        </Box>
      ) : nextPendingTodo ? (
        <Box width="100%" flexDirection="column">
          <MessageResponse>
            <ThemedText dimColor>Next: {nextPendingTodo}</ThemedText>
          </MessageResponse>
        </Box>
      ) : null}
    </Box>
  )
}
