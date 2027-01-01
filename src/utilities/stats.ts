import {
  getModelUsage,
  getTotalApiDuration,
  getTotalCost,
  getTotalDuration,
  getTotalInputTokens,
  getTotalLinesAdded,
  getTotalLinesRemoved,
  getTotalOutputTokens,
} from '../cost_tracker.js'
import type { ModelUsage } from '../types/forward.js'
import type { LogOption } from '../types/logs.js'
import type { Message } from '../types/message.js'
import { getDefaultMainLoopModel } from './model/model.js'

export type StatsDateRange = 'all' | '7d' | '30d'

export type SessionStatsSummary = {
  messageCount: number
  userTurns: number
  assistantTurns: number
  toolCalls: number
  inputTokens: number
  outputTokens: number
  totalCostUsd: number
  apiDurationMs: number
  wallDurationMs: number
  linesAdded: number
  linesRemoved: number
}

export type DailyActivityPoint = {
  date: string // YYYY-MM-DD
  sessions: number
  messages: number
  tokens: number
}

export type AggregatedStatsData = {
  session: SessionStatsSummary
  totalSessions: number
  longestSessionDurationMs: number
  activeDays: number
  totalDays: number
  currentStreak: number
  longestStreak: number
  peakActivityDay: string | null
  favoriteModel: string | null
  totalTokens: number
  dailyActivity: DailyActivityPoint[]
  modelUsage: Record<string, ModelUsage>
  funFactoid: string
}

const BOOK_COMPARISONS = [
  { name: 'The Little Prince', tokens: 22_000 },
  { name: 'The Old Man and the Sea', tokens: 35_000 },
  { name: 'Animal Farm', tokens: 39_000 },
  { name: 'The Great Gatsby', tokens: 62_000 },
  { name: 'Brave New World', tokens: 83_000 },
  { name: 'The Hobbit', tokens: 123_000 },
  { name: '1984', tokens: 123_000 },
  { name: 'Pride and Prejudice', tokens: 156_000 },
  { name: 'Dune', tokens: 244_000 },
  { name: 'Moby-Dick', tokens: 268_000 },
  { name: 'The Lord of the Rings', tokens: 576_000 },
  { name: 'War and Peace', tokens: 730_000 },
] as const

export function computeSessionStats(
  messages: readonly Message[],
): SessionStatsSummary {
  let userTurns = 0
  let assistantTurns = 0
  let toolCalls = 0

  for (const m of messages) {
    if (m.type === 'user' && !m.isMeta) userTurns++
    else if (m.type === 'assistant') {
      assistantTurns++
      if (Array.isArray(m.message.content)) {
        for (const b of m.message.content) {
          if (b.type === 'tool_use') toolCalls++
        }
      }
    }
  }

  return {
    messageCount: messages.length,
    userTurns,
    assistantTurns,
    toolCalls,
    inputTokens: getTotalInputTokens(),
    outputTokens: getTotalOutputTokens(),
    totalCostUsd: getTotalCost(),
    apiDurationMs: getTotalApiDuration(),
    wallDurationMs: getTotalDuration(),
    linesAdded: getTotalLinesAdded(),
    linesRemoved: getTotalLinesRemoved(),
  }
}

function toIsoDay(value: Date | number | string | undefined): string {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString().slice(0, 10)
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return new Date(value).toISOString().slice(0, 10)
  }
  if (typeof value === 'string' && value.trim()) {
    const d = new Date(value)
    if (!Number.isNaN(d.getTime())) {
      return d.toISOString().slice(0, 10)
    }
  }
  return new Date().toISOString().slice(0, 10)
}

function computeStreaks(sortedDays: readonly string[], todayIso: string): {
  currentStreak: number
  longestStreak: number
} {
  if (sortedDays.length === 0) {
    return { currentStreak: 0, longestStreak: 0 }
  }
  const dayNums = sortedDays.map(d =>
    Math.floor(new Date(`${d}T00:00:00Z`).getTime() / 86_400_000),
  )
  let longest = 1
  let run = 1
  for (let i = 1; i < dayNums.length; i++) {
    if (dayNums[i]! - dayNums[i - 1]! === 1) {
      run++
      if (run > longest) longest = run
    } else if (dayNums[i]! !== dayNums[i - 1]!) {
      run = 1
    }
  }

  const todayNum = Math.floor(
    new Date(`${todayIso}T00:00:00Z`).getTime() / 86_400_000,
  )
  const lastNum = dayNums[dayNums.length - 1]!
  let current = 0
  if (todayNum - lastNum <= 1) {
    current = 1
    for (let i = dayNums.length - 1; i > 0; i--) {
      if (dayNums[i]! - dayNums[i - 1]! === 1) {
        current++
      } else {
        break
      }
    }
  }
  return { currentStreak: current, longestStreak: longest }
}

function buildFunFactoid(totalTokens: number): string {
  if (totalTokens < BOOK_COMPARISONS[0]!.tokens) {
    return ''
  }
  let matched: (typeof BOOK_COMPARISONS)[number] = BOOK_COMPARISONS[0]!
  for (const book of BOOK_COMPARISONS) {
    if (totalTokens >= book.tokens) {
      matched = book
    }
  }
  const ratio = totalTokens / matched.tokens
  if (ratio >= 2) {
    return `You've processed ~${Math.floor(ratio)}x more tokens than ${matched.name}`
  }
  return `You've processed about as many tokens as ${matched.name}`
}

export function aggregateStatsForRange(params: {
  sessionStats: SessionStatsSummary
  savedLogs?: readonly LogOption[]
  activeModel?: string | null
  dateRange?: StatsDateRange
}): AggregatedStatsData {
  const {
    sessionStats,
    savedLogs = [],
    activeModel,
    dateRange = 'all',
  } = params

  const now = new Date()
  const todayIso = now.toISOString().slice(0, 10)
  const cutoffMs =
    dateRange === '7d'
      ? now.getTime() - 7 * 86_400_000
      : dateRange === '30d'
        ? now.getTime() - 30 * 86_400_000
        : 0

  const byDay = new Map<string, DailyActivityPoint>()
  const recordDay = (day: string, sessionsDelta: number, msgs: number, toks: number) => {
    const existing = byDay.get(day) ?? {
      date: day,
      sessions: 0,
      messages: 0,
      tokens: 0,
    }
    existing.sessions += sessionsDelta
    existing.messages += msgs
    existing.tokens += toks
    byDay.set(day, existing)
  }

  let filteredSessions = 0
  let longestDurationMs = sessionStats.wallDurationMs

  for (const log of savedLogs) {
    const modDate =
      log.modified instanceof Date
        ? log.modified
        : typeof log.modified === 'number' || typeof log.modified === 'string'
          ? new Date(log.modified)
          : now
    const modMs = Number.isNaN(modDate.getTime()) ? now.getTime() : modDate.getTime()
    if (cutoffMs > 0 && modMs < cutoffMs) {
      continue
    }
    filteredSessions++
    const day = toIsoDay(modDate)
    const msgCount = log.messageCount || log.messages?.length || 1
    recordDay(day, 1, msgCount, msgCount * 350)

    const createdDate =
      log.created instanceof Date
        ? log.created
        : typeof log.created === 'number' || typeof log.created === 'string'
          ? new Date(log.created)
          : modDate
    const dur = Math.max(0, modMs - (createdDate.getTime() || modMs))
    if (dur > longestDurationMs) {
      longestDurationMs = dur
    }
  }

  // Always include the live session
  const liveTokens = sessionStats.inputTokens + sessionStats.outputTokens
  if (
    filteredSessions === 0 ||
    sessionStats.messageCount > 0 ||
    liveTokens > 0
  ) {
    filteredSessions = Math.max(1, filteredSessions)
    recordDay(
      todayIso,
      savedLogs.length === 0 ? 1 : 0,
      sessionStats.messageCount,
      liveTokens,
    )
  }

  const dailyActivity = Array.from(byDay.values()).sort((a, b) =>
    a.date.localeCompare(b.date),
  )
  const sortedDays = dailyActivity.map(d => d.date)
  const { currentStreak, longestStreak } = computeStreaks(sortedDays, todayIso)

  let peakDay: string | null = null
  let peakScore = -1
  for (const pt of dailyActivity) {
    const score = pt.tokens + pt.messages * 200 + pt.sessions * 500
    if (score > peakScore) {
      peakScore = score
      peakDay = pt.date
    }
  }

  const rawModelUsage = getModelUsage()
  const modelUsage: Record<string, ModelUsage> = { ...rawModelUsage }
  if (Object.keys(modelUsage).length === 0) {
    const fallbackModel = activeModel || getDefaultMainLoopModel()
    modelUsage[fallbackModel] = {
      inputTokens: sessionStats.inputTokens,
      outputTokens: sessionStats.outputTokens,
      cacheReadInputTokens: 0,
      cacheCreationInputTokens: 0,
      webSearchRequests: 0,
      costUsd: sessionStats.totalCostUsd,
      contextWindow: 200_000,
      maxOutputTokens: 16_384,
    }
  }

  const sortedModels = Object.entries(modelUsage).sort(
    ([, a], [, b]) =>
      b.inputTokens + b.outputTokens - (a.inputTokens + a.outputTokens),
  )
  const favoriteModel = sortedModels[0]?.[0] ?? activeModel ?? null
  const modelTotalTokens = sortedModels.reduce(
    (s, [, u]) => s + u.inputTokens + u.outputTokens,
    0,
  )
  const historicalTokens = dailyActivity.reduce((s, d) => s + d.tokens, 0)
  const totalTokens = Math.max(liveTokens, modelTotalTokens, historicalTokens)

  const totalDays =
    dateRange === '7d'
      ? 7
      : dateRange === '30d'
        ? 30
        : Math.max(1, sortedDays.length)

  return {
    session: sessionStats,
    totalSessions: filteredSessions,
    longestSessionDurationMs: longestDurationMs,
    activeDays: sortedDays.length,
    totalDays,
    currentStreak,
    longestStreak,
    peakActivityDay: peakDay,
    favoriteModel,
    totalTokens,
    dailyActivity,
    modelUsage,
    funFactoid: buildFunFactoid(totalTokens),
  }
}

export type HeatmapCell = {
  date: string
  level: 0 | 1 | 2 | 3 | 4
}

/**
 * Generates a 7-day-of-week x `weeks` matrix for the GitHub-style terminal
 * activity heatmap in `/stats`.
 */
export function buildActivityHeatmapMatrix(
  dailyActivity: readonly DailyActivityPoint[],
  weeks = 20,
): { rows: HeatmapCell[][]; monthHeader: string } {
  const safeWeeks = Math.max(8, Math.min(36, weeks))
  const map = new Map<string, number>()
  let maxScore = 0
  for (const pt of dailyActivity) {
    const score = pt.tokens + pt.messages * 250 + pt.sessions * 500
    map.set(pt.date, score)
    if (score > maxScore) maxScore = score
  }

  const today = new Date()
  const todayUtc = new Date(
    Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()),
  )
  // Align end of grid to Saturday of current week
  const endDow = todayUtc.getUTCDay()
  const endSaturday = new Date(
    todayUtc.getTime() + (6 - endDow) * 86_400_000,
  )
  const startSunday = new Date(
    endSaturday.getTime() - (safeWeeks * 7 - 1) * 86_400_000,
  )

  const rows: HeatmapCell[][] = Array.from({ length: 7 }, () => [])
  const monthTicks: Array<{ col: number; label: string }> = []
  let lastMonth = -1

  for (let w = 0; w < safeWeeks; w++) {
    for (let dow = 0; dow < 7; dow++) {
      const cellDate = new Date(
        startSunday.getTime() + (w * 7 + dow) * 86_400_000,
      )
      const iso = cellDate.toISOString().slice(0, 10)
      if (dow === 0) {
        const m = cellDate.getUTCMonth()
        if (m !== lastMonth) {
          lastMonth = m
          monthTicks.push({
            col: w * 2,
            label: cellDate.toLocaleDateString('en-US', {
              month: 'short',
              timeZone: 'UTC',
            }),
          })
        }
      }
      const score = map.get(iso) ?? 0
      let level: 0 | 1 | 2 | 3 | 4 = 0
      if (score > 0 && maxScore > 0) {
        const ratio = score / maxScore
        level = ratio >= 0.75 ? 4 : ratio >= 0.5 ? 3 : ratio >= 0.25 ? 2 : 1
      } else if (score > 0) {
        level = 2
      }
      rows[dow]!.push({ date: iso, level })
    }
  }

  let header = '    '
  let pos = 0
  for (const tick of monthTicks) {
    if (tick.col >= pos) {
      header += ' '.repeat(tick.col - pos) + tick.label
      pos = tick.col + tick.label.length
    }
  }

  return { rows, monthHeader: header }
}
