import figures from 'figures'
import React, { useMemo, useState } from 'react'
import { formatCost } from '../cost_tracker.js'
import { useTerminalSize } from '../hooks/use_terminal_size.js'
import { Box } from '../ink/components/box.js'
import { useInput } from '../ink/hooks/use_input.js'
import type { LogOption } from '../types/logs.js'
import { formatDuration, formatNumber } from '../utilities/format.js'
import { getCanonicalName } from '../utilities/model/model.js'
import {
  aggregateStatsForRange,
  buildActivityHeatmapMatrix,
  type SessionStatsSummary,
  type StatsDateRange,
} from '../utilities/stats.js'
import { Pane } from './design_system/pane.js'
import { ProgressBar } from './design_system/progress_bar.js'
import { ThemedText } from './design_system/themed_text.js'

const DATE_RANGE_ORDER: readonly StatsDateRange[] = ['all', '7d', '30d']
const DATE_RANGE_LABELS: Record<StatsDateRange, string> = {
  all: 'All time',
  '7d': 'Last 7 days',
  '30d': 'Last 30 days',
}

const HEATMAP_GLYPHS: Record<0 | 1 | 2 | 3 | 4, string> = {
  0: '· ',
  1: '░ ',
  2: '▒ ',
  3: '▓ ',
  4: '█ ',
}

const DOW_LABELS = ['   ', 'Mon', '   ', 'Wed', '   ', 'Fri', '   '] as const

function formatPeakDay(isoDate: string): string {
  const d = new Date(`${isoDate}T00:00:00Z`)
  if (Number.isNaN(d.getTime())) return isoDate
  return d.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  })
}

export type StatsProps = {
  stats: SessionStatsSummary
  savedLogs?: readonly LogOption[]
  activeModel?: string | null
  initialTab?: 'Overview' | 'Models'
  onClose?: () => void
}

/**
 * `v1`-parity 2-tab `/stats` `<Pane color="claude">` (`Overview` | `Models`)
 * featuring an activity heatmap, `r` date-range cycling (`All time` /
 * `Last 7 days` / `Last 30 days`), 2-column metrics, and per-model breakdown.
 */
export function Stats({
  stats,
  savedLogs = [],
  activeModel,
  initialTab = 'Overview',
  onClose,
}: StatsProps): React.ReactNode {
  const { columns } = useTerminalSize()
  const [activeTab, setActiveTab] = useState<'Overview' | 'Models'>(initialTab)
  const [dateRange, setDateRange] = useState<StatsDateRange>('all')
  const [modelScroll, setModelScroll] = useState(0)

  const allTimeData = useMemo(
    () =>
      aggregateStatsForRange({
        sessionStats: stats,
        savedLogs,
        activeModel,
        dateRange: 'all',
      }),
    [activeModel, savedLogs, stats],
  )

  const rangeData = useMemo(
    () =>
      dateRange === 'all'
        ? allTimeData
        : aggregateStatsForRange({
            sessionStats: stats,
            savedLogs,
            activeModel,
            dateRange,
          }),
    [activeModel, allTimeData, dateRange, savedLogs, stats],
  )

  const weeks = Math.max(10, Math.min(26, Math.floor((columns - 10) / 2)))
  const heatmap = useMemo(
    () => buildActivityHeatmapMatrix(allTimeData.dailyActivity, weeks),
    [allTimeData.dailyActivity, weeks],
  )

  const modelEntries = useMemo(
    () =>
      Object.entries(rangeData.modelUsage).sort(
        ([, a], [, b]) =>
          b.inputTokens + b.outputTokens - (a.inputTokens + a.outputTokens),
      ),
    [rangeData.modelUsage],
  )

  const VISIBLE_MODELS = 4

  useInput((input, key, event) => {
    if (key.escape || key.return || (key.ctrl && (input === 'c' || input === 'd'))) {
      onClose?.()
      event.stopImmediatePropagation()
      return
    }
    if (key.tab || key.leftArrow || key.rightArrow) {
      setActiveTab(prev => (prev === 'Overview' ? 'Models' : 'Overview'))
      event.stopImmediatePropagation()
      return
    }
    if (input === 'r' && !key.ctrl && !key.meta) {
      setDateRange(curr => {
        const idx = DATE_RANGE_ORDER.indexOf(curr)
        return DATE_RANGE_ORDER[(idx + 1) % DATE_RANGE_ORDER.length] ?? 'all'
      })
      event.stopImmediatePropagation()
      return
    }
    if (activeTab === 'Models') {
      if (key.downArrow || input === 'j') {
        setModelScroll(prev =>
          Math.max(0, Math.min(prev + 2, modelEntries.length - VISIBLE_MODELS)),
        )
        event.stopImmediatePropagation()
      } else if (key.upArrow || input === 'k') {
        setModelScroll(prev => Math.max(0, prev - 2))
        event.stopImmediatePropagation()
      }
    }
  })

  const dateRangeRow = (
    <Box flexDirection="row" gap={1}>
      {DATE_RANGE_ORDER.map((r, i) => (
        <ThemedText key={r}>
          {i > 0 ? <ThemedText dimColor> · </ThemedText> : null}
          {r === dateRange ? (
            <ThemedText bold color="claude">
              {DATE_RANGE_LABELS[r]}
            </ThemedText>
          ) : (
            <ThemedText dimColor>{DATE_RANGE_LABELS[r]}</ThemedText>
          )}
        </ThemedText>
      ))}
    </Box>
  )

  const colWidth = columns >= 74 ? 32 : Math.max(22, Math.floor((columns - 8) / 2))

  return (
    <Pane color="claude">
      <Box flexDirection="column" gap={1} width="100%">
        {/* Tab bar */}
        <Box flexDirection="row" gap={2}>
          <ThemedText bold color="claude">
            Stats:
          </ThemedText>
          {(['Overview', 'Models'] as const).map(tab => {
            const selected = tab === activeTab
            return (
              <ThemedText
                key={tab}
                bold={selected}
                underline={selected}
                color={selected ? 'claude' : 'inactive'}
              >
                {selected ? `[${tab}]` : tab}
              </ThemedText>
            )
          })}
          <ThemedText dimColor>(tab to switch)</ThemedText>
        </Box>

        {activeTab === 'Overview' ? (
          <Box flexDirection="column" gap={1}>
            {/* Activity Heatmap */}
            <Box flexDirection="column">
              <ThemedText dimColor>{heatmap.monthHeader}</ThemedText>
              {heatmap.rows.map((row, dow) => (
                <Box key={dow} flexDirection="row">
                  <ThemedText dimColor>{DOW_LABELS[dow]} </ThemedText>
                  {row.map((cell, wIdx) => (
                    <ThemedText
                      key={wIdx}
                      color={cell.level === 0 ? 'subtle' : 'claude'}
                      dimColor={cell.level <= 1}
                      bold={cell.level === 4}
                    >
                      {HEATMAP_GLYPHS[cell.level]}
                    </ThemedText>
                  ))}
                </Box>
              ))}
            </Box>

            {dateRangeRow}

            {/* Two-column metrics matching v1 OverviewTab */}
            <Box flexDirection="column">
              <Box flexDirection="row" gap={3}>
                <Box width={colWidth}>
                  <ThemedText wrap="truncate">
                    Favorite model:{' '}
                    <ThemedText color="claude" bold>
                      {rangeData.favoriteModel
                        ? getCanonicalName(rangeData.favoriteModel)
                        : 'default'}
                    </ThemedText>
                  </ThemedText>
                </Box>
                <Box width={colWidth}>
                  <ThemedText wrap="truncate">
                    Total tokens:{' '}
                    <ThemedText color="claude">
                      {formatNumber(rangeData.totalTokens)}
                    </ThemedText>
                  </ThemedText>
                </Box>
              </Box>

              <Box flexDirection="row" gap={3}>
                <Box width={colWidth}>
                  <ThemedText wrap="truncate">
                    Sessions:{' '}
                    <ThemedText color="claude">
                      {formatNumber(rangeData.totalSessions)}
                    </ThemedText>
                  </ThemedText>
                </Box>
                <Box width={colWidth}>
                  <ThemedText wrap="truncate">
                    Longest session:{' '}
                    <ThemedText color="claude">
                      {formatDuration(rangeData.longestSessionDurationMs)}
                    </ThemedText>
                  </ThemedText>
                </Box>
              </Box>

              <Box flexDirection="row" gap={3}>
                <Box width={colWidth}>
                  <ThemedText wrap="truncate">
                    Active days:{' '}
                    <ThemedText color="claude">{rangeData.activeDays}</ThemedText>
                    <ThemedText dimColor>/{rangeData.totalDays}</ThemedText>
                  </ThemedText>
                </Box>
                <Box width={colWidth}>
                  <ThemedText wrap="truncate">
                    Longest streak:{' '}
                    <ThemedText color="claude" bold>
                      {rangeData.longestStreak}
                    </ThemedText>{' '}
                    {rangeData.longestStreak === 1 ? 'day' : 'days'}
                  </ThemedText>
                </Box>
              </Box>

              <Box flexDirection="row" gap={3}>
                <Box width={colWidth}>
                  <ThemedText wrap="truncate">
                    {rangeData.peakActivityDay ? (
                      <>
                        Most active day:{' '}
                        <ThemedText color="claude">
                          {formatPeakDay(rangeData.peakActivityDay)}
                        </ThemedText>
                      </>
                    ) : (
                      <>
                        Turns:{' '}
                        <ThemedText color="claude">
                          {stats.userTurns}u / {stats.assistantTurns}a
                        </ThemedText>
                      </>
                    )}
                  </ThemedText>
                </Box>
                <Box width={colWidth}>
                  <ThemedText wrap="truncate">
                    Current streak:{' '}
                    <ThemedText color="claude" bold>
                      {allTimeData.currentStreak}
                    </ThemedText>{' '}
                    {allTimeData.currentStreak === 1 ? 'day' : 'days'}
                  </ThemedText>
                </Box>
              </Box>

              <Box flexDirection="row" gap={3}>
                <Box width={colWidth}>
                  <ThemedText wrap="truncate">
                    Session cost:{' '}
                    <ThemedText color="claude">
                      {formatCost(stats.totalCostUsd, 4)}
                    </ThemedText>
                  </ThemedText>
                </Box>
                <Box width={colWidth}>
                  <ThemedText wrap="truncate">
                    Code changes:{' '}
                    <ThemedText color="success">+{stats.linesAdded}</ThemedText>
                    {' / '}
                    <ThemedText color="error">-{stats.linesRemoved}</ThemedText>
                  </ThemedText>
                </Box>
              </Box>
            </Box>

            {rangeData.funFactoid ? (
              <ThemedText color="suggestion">{rangeData.funFactoid}</ThemedText>
            ) : null}
          </Box>
        ) : (
          <Box flexDirection="column" gap={1}>
            {dateRangeRow}

            {modelEntries.length === 0 ? (
              <ThemedText dimColor>No model usage data recorded yet.</ThemedText>
            ) : (
              <>
                <Box flexDirection="column">
                  <ThemedText bold>Token Share by Model</ThemedText>
                  {modelEntries.slice(0, 4).map(([modelId, usage]) => {
                    const mTokens = usage.inputTokens + usage.outputTokens
                    const totalModelTok = modelEntries.reduce(
                      (s, [, u]) => s + u.inputTokens + u.outputTokens,
                      0,
                    )
                    const share =
                      totalModelTok > 0 ? mTokens / totalModelTok : 0
                    return (
                      <Box key={modelId} flexDirection="row" gap={1}>
                        <Box width={22}>
                          <ThemedText wrap="truncate">
                            {getCanonicalName(modelId)}
                          </ThemedText>
                        </Box>
                        <ProgressBar
                          ratio={share}
                          width={Math.min(32, Math.max(12, columns - 40))}
                          fillColor="claude"
                          emptyColor="rate_limit_empty"
                        />
                        <ThemedText dimColor>
                          {(share * 100).toFixed(1)}%
                        </ThemedText>
                      </Box>
                    )
                  })}
                </Box>

                {/* Two-column model breakdown matching v1 ModelsTab */}
                {(() => {
                  const visible = modelEntries.slice(
                    modelScroll,
                    modelScroll + VISIBLE_MODELS,
                  )
                  const mid = Math.ceil(visible.length / 2)
                  const left = visible.slice(0, mid)
                  const right = visible.slice(mid)
                  const totalTok = Math.max(
                    1,
                    modelEntries.reduce(
                      (s, [, u]) => s + u.inputTokens + u.outputTokens,
                      0,
                    ),
                  )
                  const renderEntry = ([m, u]: (typeof visible)[number]) => {
                    const mt = u.inputTokens + u.outputTokens
                    const pct =
                      u.inputTokens + u.outputTokens === 0
                        ? '0.0'
                        : ((mt / totalTok) * 100).toFixed(1)
                    return (
                      <Box key={m} flexDirection="column">
                        <ThemedText>
                          {figures.bullet}{' '}
                          <ThemedText bold>{getCanonicalName(m)}</ThemedText>{' '}
                          <ThemedText dimColor>({pct}%)</ThemedText>
                        </ThemedText>
                        <ThemedText dimColor>
                          {'  '}In: {formatNumber(u.inputTokens)} · Out:{' '}
                          {formatNumber(u.outputTokens)} ·{' '}
                          {formatCost(u.costUsd, 4)}
                        </ThemedText>
                      </Box>
                    )
                  }
                  return (
                    <Box flexDirection="row" gap={3}>
                      <Box flexDirection="column" width={colWidth}>
                        {left.map(renderEntry)}
                      </Box>
                      <Box flexDirection="column" width={colWidth}>
                        {right.map(renderEntry)}
                      </Box>
                    </Box>
                  )
                })()}

                {modelEntries.length > VISIBLE_MODELS ? (
                  <ThemedText dimColor>
                    Showing {modelScroll + 1}–
                    {Math.min(modelScroll + VISIBLE_MODELS, modelEntries.length)}{' '}
                    of {modelEntries.length} models (↑/↓ to scroll)
                  </ThemedText>
                ) : null}
              </>
            )}
          </Box>
        )}

        <ThemedText dimColor>
          Esc to close · Tab/←/→ to switch tabs · r to cycle dates
        </ThemedText>
      </Box>
    </Pane>
  )
}
