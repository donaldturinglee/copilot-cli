import { diffLines } from 'diff'
import { getSessionId } from '../bootstrap/state.js'
import {
  getTotalCost,
  getTotalLinesAdded,
  getTotalLinesRemoved,
} from '../cost_tracker.js'
import type { LogOption } from '../types/logs.js'
import type { Message } from '../types/message.js'

export type ToolFrequencyEntry = {
  toolName: string
  count: number
  percentage: number
}

export type EditedFileEntry = {
  filePath: string
  editCount: number
  linesAdded: number
  linesRemoved: number
}

export type SessionInsightsReport = {
  generatedAt: string
  windowDays?: number
  totalSessions: number
  totalMessages: number
  totalUserPrompts: number
  totalAssistantTurns: number
  totalToolCalls: number
  toolFrequency: ToolFrequencyEntry[]
  linesAdded: number
  linesRemoved: number
  estimatedInputTokens: number
  estimatedOutputTokens: number
  estimatedTotalTokens: number
  estimatedCostUsd: number
  topEditedFiles: EditedFileEntry[]
  hourlyActivity: number[]
}

export type AnalyzeSessionsInsightsParams = {
  currentMessages?: readonly Message[]
  savedLogs?: readonly LogOption[]
  days?: number
}

const FILE_MUTATION_TOOLS = new Set<string>([
  'Edit',
  'FileEdit',
  'MultiEdit',
  'Write',
  'FileWrite',
  'NotebookEdit',
  'ApplyPatch',
  'replace_string',
])

export function escapeHtmlForInsights(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function countNonEmptyLines(text: string): number {
  if (text.length === 0) return 0
  const normalized = text.endsWith('\n') ? text.slice(0, -1) : text
  if (normalized.length === 0) return 0
  return normalized.split('\n').length
}

function computeEditDelta(
  oldStr: string,
  newStr: string,
): { added: number; removed: number } {
  let added = 0
  let removed = 0
  const parts = diffLines(oldStr, newStr)
  for (const part of parts) {
    const count =
      typeof part.count === 'number'
        ? part.count
        : countNonEmptyLines(part.value)
    if (part.added) {
      added += count
    } else if (part.removed) {
      removed += count
    }
  }
  return { added, removed }
}

function inspectToolMutation(
  toolName: string,
  input: unknown,
): { filePath?: string; added: number; removed: number } | null {
  if (!input || typeof input !== 'object') return null
  const rec = input as Record<string, unknown>

  const rawPath =
    rec['file_path'] ??
    rec['filePath'] ??
    rec['notebook_path'] ??
    rec['path']
  const filePath =
    typeof rawPath === 'string' && rawPath.trim() ? rawPath.trim() : undefined

  const hasEditStrings =
    typeof rec['old_string'] === 'string' ||
    typeof rec['new_string'] === 'string'
  const hasEditsArray = Array.isArray(rec['edits'])
  const hasWriteContent =
    typeof rec['content'] === 'string' || typeof rec['new_source'] === 'string'

  if (
    !FILE_MUTATION_TOOLS.has(toolName) &&
    !hasEditStrings &&
    !hasEditsArray
  ) {
    return null
  }

  let added = 0
  let removed = 0

  if (hasEditStrings) {
    const oldStr =
      typeof rec['old_string'] === 'string' ? rec['old_string'] : ''
    const newStr =
      typeof rec['new_string'] === 'string' ? rec['new_string'] : ''
    const delta = computeEditDelta(oldStr, newStr)
    added += delta.added
    removed += delta.removed
  } else if (hasEditsArray) {
    for (const item of rec['edits'] as unknown[]) {
      if (item && typeof item === 'object') {
        const editRec = item as Record<string, unknown>
        const oldStr =
          typeof editRec['old_string'] === 'string'
            ? editRec['old_string']
            : ''
        const newStr =
          typeof editRec['new_string'] === 'string'
            ? editRec['new_string']
            : ''
        const delta = computeEditDelta(oldStr, newStr)
        added += delta.added
        removed += delta.removed
      }
    }
  } else if (hasWriteContent) {
    const content =
      typeof rec['content'] === 'string'
        ? rec['content']
        : typeof rec['new_source'] === 'string'
          ? rec['new_source']
          : ''
    added += countNonEmptyLines(content)
  }

  return {
    ...(filePath ? { filePath } : {}),
    added,
    removed,
  }
}

function estimateCostForModelTokens(
  model: string | undefined,
  inputTokens: number,
  outputTokens: number,
): number {
  const lower = (model ?? '').toLowerCase()
  if (lower.includes('opus')) {
    return (inputTokens / 1_000_000) * 5 + (outputTokens / 1_000_000) * 25
  }
  if (lower.includes('haiku')) {
    return (inputTokens / 1_000_000) * 1 + (outputTokens / 1_000_000) * 5
  }
  // Default Sonnet-tier estimate ($3 / $15 per MTok)
  return (inputTokens / 1_000_000) * 3 + (outputTokens / 1_000_000) * 15
}

export function analyzeSessionsInsights(
  params: AnalyzeSessionsInsightsParams,
): SessionInsightsReport {
  const nowMs = Date.now()
  const windowDays =
    typeof params.days === 'number' &&
    Number.isFinite(params.days) &&
    params.days > 0
      ? params.days
      : undefined
  const cutoffMs =
    windowDays !== undefined ? nowMs - windowDays * 86_400_000 : undefined

  const hourlyActivity = new Array<number>(24).fill(0)
  const toolCounts = new Map<string, number>()
  const fileStats = new Map<
    string,
    { editCount: number; linesAdded: number; linesRemoved: number }
  >()
  const seenMessageUuids = new Set<string>()
  const countedSessionIds = new Set<string>()

  let totalMessages = 0
  let totalUserPrompts = 0
  let totalAssistantTurns = 0
  let totalToolCalls = 0
  let linesAdded = 0
  let linesRemoved = 0
  let estimatedInputTokens = 0
  let estimatedOutputTokens = 0
  let estimatedCostUsd = 0

  const ingestMessage = (msg: Message) => {
    if (msg.uuid && seenMessageUuids.has(msg.uuid)) {
      return
    }
    if (cutoffMs !== undefined && msg.timestamp) {
      const ts = Date.parse(msg.timestamp)
      if (!Number.isNaN(ts) && ts < cutoffMs) {
        return
      }
    }
    if (msg.uuid) {
      seenMessageUuids.add(msg.uuid)
    }

    totalMessages++

    if (msg.timestamp) {
      const dt = new Date(msg.timestamp)
      if (!Number.isNaN(dt.getTime())) {
        const hr = dt.getHours()
        hourlyActivity[hr] = (hourlyActivity[hr] ?? 0) + 1
      }
    }

    if (msg.type === 'user') {
      if (!msg.isMeta) {
        totalUserPrompts++
      }
      const content = msg.message.content
      let chars = 0
      if (typeof content === 'string') {
        chars = content.length
      } else if (Array.isArray(content)) {
        for (const b of content) {
          if (b.type === 'text') {
            chars += b.text.length
          }
        }
      }
      estimatedInputTokens += Math.ceil(chars / 4)
      return
    }

    if (msg.type === 'assistant') {
      totalAssistantTurns++
      const usage = (
        msg.message as {
          model?: string
          usage?: {
            input_tokens?: number
            output_tokens?: number
            cache_read_input_tokens?: number | null
            cache_creation_input_tokens?: number | null
          }
        }
      ).usage
      const modelName = (msg.message as { model?: string }).model

      let turnIn = 0
      let turnOut = 0
      if (
        usage &&
        (typeof usage.input_tokens === 'number' ||
          typeof usage.output_tokens === 'number')
      ) {
        turnIn =
          (usage.input_tokens ?? 0) +
          (usage.cache_read_input_tokens ?? 0) +
          (usage.cache_creation_input_tokens ?? 0)
        turnOut = usage.output_tokens ?? 0
        estimatedInputTokens += turnIn
        estimatedOutputTokens += turnOut
      } else if (Array.isArray(msg.message.content)) {
        let outChars = 0
        for (const block of msg.message.content) {
          if (block.type === 'text') {
            outChars += block.text.length
          } else if (block.type === 'tool_use') {
            outChars += JSON.stringify(block.input ?? {}).length
          }
        }
        turnOut = Math.ceil(outChars / 4)
        estimatedOutputTokens += turnOut
      }

      estimatedCostUsd += estimateCostForModelTokens(modelName, turnIn, turnOut)

      if (Array.isArray(msg.message.content)) {
        for (const block of msg.message.content) {
          if (block.type !== 'tool_use') continue
          totalToolCalls++
          toolCounts.set(block.name, (toolCounts.get(block.name) ?? 0) + 1)

          const mutation = inspectToolMutation(block.name, block.input)
          if (mutation) {
            linesAdded += mutation.added
            linesRemoved += mutation.removed
            if (mutation.filePath) {
              const prev = fileStats.get(mutation.filePath) ?? {
                editCount: 0,
                linesAdded: 0,
                linesRemoved: 0,
              }
              fileStats.set(mutation.filePath, {
                editCount: prev.editCount + 1,
                linesAdded: prev.linesAdded + mutation.added,
                linesRemoved: prev.linesRemoved + mutation.removed,
              })
            }
          }
        }
      }
    }
  }

  // 1. Ingest saved session logs
  const savedLogs = params.savedLogs ?? []
  for (let idx = 0; idx < savedLogs.length; idx++) {
    const log = savedLogs[idx]!
    const modMs =
      log.modified instanceof Date && !Number.isNaN(log.modified.getTime())
        ? log.modified.getTime()
        : Date.parse(log.date)
    if (cutoffMs !== undefined && !Number.isNaN(modMs) && modMs < cutoffMs) {
      continue
    }

    const sid = log.sessionId ?? log.fullPath ?? `saved-${idx}`
    countedSessionIds.add(sid)

    if (log.messages && log.messages.length > 0) {
      for (const m of log.messages) {
        ingestMessage(m)
      }
    } else {
      // Lite log summary fallback
      const approxCount = Math.max(
        log.messageCount ?? 0,
        log.firstPrompt ? 1 : 0,
      )
      totalMessages += approxCount
      if (log.firstPrompt) {
        totalUserPrompts++
        estimatedInputTokens += Math.ceil(log.firstPrompt.length / 4)
      }
      if (!Number.isNaN(modMs)) {
        const dt = new Date(modMs)
        const hr = dt.getHours()
        hourlyActivity[hr] = (hourlyActivity[hr] ?? 0) + 1
      }
    }
  }

  // 2. Ingest active in-memory session messages
  const currentMessages = params.currentMessages ?? []
  if (currentMessages.length > 0) {
    const activeSid = getSessionId()
    const beforeCount = seenMessageUuids.size
    const prevTotalMessages = totalMessages
    for (const m of currentMessages) {
      ingestMessage(m)
    }
    if (totalMessages > prevTotalMessages || seenMessageUuids.size > beforeCount) {
      countedSessionIds.add(activeSid)
    }

    linesAdded = Math.max(linesAdded, getTotalLinesAdded())
    linesRemoved = Math.max(linesRemoved, getTotalLinesRemoved())
    estimatedCostUsd = Math.max(estimatedCostUsd, getTotalCost())
  }

  const toolFrequency: ToolFrequencyEntry[] = Array.from(toolCounts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([toolName, count]) => ({
      toolName,
      count,
      percentage:
        totalToolCalls > 0
          ? Math.round((count / totalToolCalls) * 1000) / 10
          : 0,
    }))

  const topEditedFiles: EditedFileEntry[] = Array.from(fileStats.entries())
    .map(([filePath, stats]) => ({
      filePath,
      editCount: stats.editCount,
      linesAdded: stats.linesAdded,
      linesRemoved: stats.linesRemoved,
    }))
    .sort(
      (a, b) =>
        b.editCount - a.editCount ||
        b.linesAdded + b.linesRemoved - (a.linesAdded + a.linesRemoved) ||
        a.filePath.localeCompare(b.filePath),
    )
    .slice(0, 15)

  const estimatedTotalTokens = estimatedInputTokens + estimatedOutputTokens

  return {
    generatedAt: new Date(nowMs).toISOString(),
    ...(windowDays !== undefined ? { windowDays } : {}),
    totalSessions: countedSessionIds.size,
    totalMessages,
    totalUserPrompts,
    totalAssistantTurns,
    totalToolCalls,
    toolFrequency,
    linesAdded,
    linesRemoved,
    estimatedInputTokens,
    estimatedOutputTokens,
    estimatedTotalTokens,
    estimatedCostUsd: Math.round(estimatedCostUsd * 1_000_000) / 1_000_000,
    topEditedFiles,
    hourlyActivity,
  }
}

function renderAsciiBar(value: number, max: number, width = 20): string {
  if (max <= 0 || value <= 0) return '░'.repeat(width)
  const filled = Math.max(1, Math.min(width, Math.round((value / max) * width)))
  return `${'█'.repeat(filled)}${'░'.repeat(width - filled)}`
}

export function renderInsightsTextSummary(
  report: SessionInsightsReport,
): string {
  const windowHeader = report.windowDays
    ? ` (Last ${report.windowDays} day${report.windowDays === 1 ? '' : 's'})`
    : ' (All Available Sessions)'

  const lines: string[] = [
    `=== Session Productivity & Analytics Insights${windowHeader} ===`,
    '',
    'Overview',
    `  Sessions Analyzed : ${report.totalSessions}`,
    `  User Prompts      : ${report.totalUserPrompts}`,
    `  Assistant Turns   : ${report.totalAssistantTurns}`,
    `  Tool Executions   : ${report.totalToolCalls}`,
    `  Lines Changed     : +${report.linesAdded} / -${report.linesRemoved}`,
    `  Estimated Tokens  : ${report.estimatedTotalTokens.toLocaleString('en-US')} (${report.estimatedInputTokens.toLocaleString('en-US')} in / ${report.estimatedOutputTokens.toLocaleString('en-US')} out)`,
    `  Estimated Cost    : $${report.estimatedCostUsd.toFixed(4)}`,
    '',
  ]

  lines.push('Tool Call Frequency')
  if (report.toolFrequency.length === 0) {
    lines.push('  (no tool executions recorded)')
  } else {
    const maxToolCount = report.toolFrequency[0]?.count ?? 1
    const maxNameLen = Math.min(
      24,
      Math.max(...report.toolFrequency.map(t => t.toolName.length), 8),
    )
    for (const entry of report.toolFrequency.slice(0, 12)) {
      const nameCol = entry.toolName.slice(0, 24).padEnd(maxNameLen)
      const bar = renderAsciiBar(entry.count, maxToolCount, 18)
      lines.push(
        `  ${nameCol}  ${bar}  ${String(entry.count).padStart(4)} (${entry.percentage.toFixed(1)}%)`,
      )
    }
  }
  lines.push('')

  lines.push('Top Edited Files')
  if (report.topEditedFiles.length === 0) {
    lines.push('  (no file edits recorded)')
  } else {
    for (const file of report.topEditedFiles.slice(0, 10)) {
      lines.push(
        `  • ${file.filePath} — ${file.editCount} edit${file.editCount === 1 ? '' : 's'} (+${file.linesAdded} / -${file.linesRemoved})`,
      )
    }
  }
  lines.push('')

  lines.push('24-Hour Activity Distribution')
  const maxHour = Math.max(...report.hourlyActivity, 0)
  for (let blockStart = 0; blockStart < 24; blockStart += 6) {
    const bucketCells: string[] = []
    for (let h = blockStart; h < blockStart + 6; h++) {
      const count = report.hourlyActivity[h] ?? 0
      const bar = renderAsciiBar(count, maxHour, 6)
      bucketCells.push(
        `${String(h).padStart(2, '0')}h ${bar} ${String(count).padStart(2)}`,
      )
    }
    lines.push(`  ${bucketCells.join(' | ')}`)
  }

  return lines.join('\n')
}

export function renderInsightsHtmlReport(
  report: SessionInsightsReport,
): string {
  const safeGeneratedAt = escapeHtmlForInsights(report.generatedAt)
  const windowSubtitle = report.windowDays
    ? `Window: Last ${escapeHtmlForInsights(String(report.windowDays))} day(s)`
    : 'Window: All analyzed sessions'

  const topTools = report.toolFrequency.slice(0, 10)
  const maxToolCount = Math.max(...topTools.map(t => t.count), 1)
  const svgHeight = Math.max(80, topTools.length * 36 + 24)

  const svgBars =
    topTools.length === 0
      ? `<text x="16" y="42" fill="#8b949e" font-size="13">No tool calls recorded in selected window.</text>`
      : topTools
          .map((tool, index) => {
            const y = 16 + index * 34
            const barWidth = Math.max(
              6,
              Math.round((tool.count / maxToolCount) * 340),
            )
            const safeName = escapeHtmlForInsights(tool.toolName)
            return [
              `<g transform="translate(0, ${y})">`,
              `  <text x="8" y="16" fill="#c9d1d9" font-size="12" font-family="monospace">${safeName}</text>`,
              `  <rect x="170" y="3" width="${barWidth}" height="18" rx="4" fill="#58a6ff" />`,
              `  <text x="${178 + barWidth}" y="16" fill="#8b949e" font-size="12">${tool.count} (${tool.percentage.toFixed(1)}%)</text>`,
              `</g>`,
            ].join('\n')
          })
          .join('\n')

  const toolTableRows =
    report.toolFrequency.length === 0
      ? `<tr><td colspan="3" class="muted">No tool executions recorded</td></tr>`
      : report.toolFrequency
          .map(
            t =>
              `<tr><td><code>${escapeHtmlForInsights(t.toolName)}</code></td><td>${t.count}</td><td>${t.percentage.toFixed(1)}%</td></tr>`,
          )
          .join('\n')

  const editedFilesRows =
    report.topEditedFiles.length === 0
      ? `<tr><td colspan="4" class="muted">No edited files recorded</td></tr>`
      : report.topEditedFiles
          .map(
            f =>
              `<tr><td><code>${escapeHtmlForInsights(f.filePath)}</code></td><td>${f.editCount}</td><td class="added">+${f.linesAdded}</td><td class="removed">-${f.linesRemoved}</td></tr>`,
          )
          .join('\n')

  const maxHourly = Math.max(...report.hourlyActivity, 1)
  const heatmapCells = report.hourlyActivity
    .map((count, hour) => {
      const ratio = count > 0 ? Math.max(0.18, count / maxHourly) : 0.06
      const alpha = ratio.toFixed(2)
      const hourLabel = `${String(hour).padStart(2, '0')}:00`
      return [
        `<div class="heat-cell" style="background: rgba(88, 166, 255, ${alpha});" title="${hourLabel} — ${count} event(s)">`,
        `  <span class="heat-hour">${String(hour).padStart(2, '0')}h</span>`,
        `  <span class="heat-count">${count}</span>`,
        `</div>`,
      ].join('\n')
    })
    .join('\n')

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Copilot CLI — Session Insights Dashboard</title>
  <style>
    :root {
      color-scheme: dark;
      --bg: #0d1117;
      --panel: #161b22;
      --border: #30363d;
      --text: #e6edf3;
      --muted: #8b949e;
      --accent: #58a6ff;
      --green: #3fb950;
      --red: #f85149;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 28px;
      background: var(--bg);
      color: var(--text);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      line-height: 1.5;
    }
    .container { max-width: 1120px; margin: 0 auto; }
    header { margin-bottom: 24px; border-bottom: 1px solid var(--border); padding-bottom: 16px; }
    h1 { margin: 0 0 6px 0; font-size: 1.65rem; }
    h2 { margin: 0 0 14px 0; font-size: 1.15rem; color: var(--text); }
    .subtitle { color: var(--muted); font-size: 0.9rem; }
    .kpi-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
      gap: 14px;
      margin-bottom: 24px;
    }
    .card {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 16px;
    }
    .kpi-label { color: var(--muted); font-size: 0.8rem; text-transform: uppercase; letter-spacing: 0.04em; }
    .kpi-value { font-size: 1.5rem; font-weight: 700; margin-top: 4px; }
    .grid-two {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(340px, 1fr));
      gap: 18px;
      margin-bottom: 24px;
    }
    table { width: 100%; border-collapse: collapse; font-size: 0.9rem; }
    th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid var(--border); }
    th { color: var(--muted); font-weight: 600; }
    code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 0.85rem; }
    .added { color: var(--green); font-weight: 600; }
    .removed { color: var(--red); font-weight: 600; }
    .muted { color: var(--muted); }
    .heatmap-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(66px, 1fr));
      gap: 8px;
    }
    .heat-cell {
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 8px 6px;
      text-align: center;
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .heat-hour { font-size: 0.75rem; color: var(--muted); }
    .heat-count { font-size: 0.95rem; font-weight: 600; }
  </style>
</head>
<body>
  <div class="container">
    <header>
      <h1>Copilot CLI — Session Insights Report</h1>
      <div class="subtitle">${windowSubtitle} · Generated ${safeGeneratedAt}</div>
    </header>

    <section class="kpi-grid">
      <div class="card">
        <div class="kpi-label">Sessions</div>
        <div class="kpi-value">${report.totalSessions}</div>
      </div>
      <div class="card">
        <div class="kpi-label">Prompts / Turns</div>
        <div class="kpi-value">${report.totalUserPrompts} / ${report.totalAssistantTurns}</div>
      </div>
      <div class="card">
        <div class="kpi-label">Tool Calls</div>
        <div class="kpi-value">${report.totalToolCalls}</div>
      </div>
      <div class="card">
        <div class="kpi-label">Lines Changed</div>
        <div class="kpi-value"><span class="added">+${report.linesAdded}</span> / <span class="removed">-${report.linesRemoved}</span></div>
      </div>
      <div class="card">
        <div class="kpi-label">Est. Tokens</div>
        <div class="kpi-value">${report.estimatedTotalTokens.toLocaleString('en-US')}</div>
      </div>
      <div class="card">
        <div class="kpi-label">Est. Cost</div>
        <div class="kpi-value">$${report.estimatedCostUsd.toFixed(4)}</div>
      </div>
    </section>

    <section class="card" style="margin-bottom: 24px;">
      <h2>Tool Call Frequency (SVG Bar Chart)</h2>
      <svg viewBox="0 0 600 ${svgHeight}" width="100%" height="${svgHeight}" role="img" aria-label="Tool call frequency bar chart">
        ${svgBars}
      </svg>
    </section>

    <section class="grid-two">
      <div class="card">
        <h2>Tool Breakdown</h2>
        <table>
          <thead>
            <tr><th>Tool</th><th>Calls</th><th>Share</th></tr>
          </thead>
          <tbody>
            ${toolTableRows}
          </tbody>
        </table>
      </div>

      <div class="card">
        <h2>Top Edited Files</h2>
        <table>
          <thead>
            <tr><th>File</th><th>Edits</th><th>Added</th><th>Removed</th></tr>
          </thead>
          <tbody>
            ${editedFilesRows}
          </tbody>
        </table>
      </div>
    </section>

    <section class="card">
      <h2>24-Hour Activity Heatmap</h2>
      <div class="heatmap-grid">
        ${heatmapCells}
      </div>
    </section>
  </div>
</body>
</html>`
}
