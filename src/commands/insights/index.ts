import { mkdir, writeFile } from 'fs/promises'
import { dirname, resolve } from 'path'
import type {
  Command,
  LocalCommandResult,
  LocalJsxCommandContext,
} from '../../types/command.js'
import type { LogOption } from '../../types/logs.js'
import { getCwd } from '../../utilities/cwd.js'
import {
  analyzeSessionsInsights,
  renderInsightsHtmlReport,
  renderInsightsTextSummary,
} from '../../utilities/insights_analyzer.js'
import {
  loadFullLog,
  loadMessageLogs,
} from '../../utilities/session_storage.js'

export type ParsedInsightsCommandArgs = {
  json: boolean
  days?: number
  htmlOutputPath?: string
}

export function parseInsightsCommandArgs(
  rawArgs: string,
): ParsedInsightsCommandArgs {
  const tokens = rawArgs.trim().split(/\s+/).filter(Boolean)
  let json = false
  let days: number | undefined
  let htmlOutputPath: string | undefined

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]!
    if (tok === '--json') {
      json = true
    } else if (tok === '--days') {
      const next = tokens[i + 1]
      if (next && !next.startsWith('--')) {
        const parsed = Number.parseFloat(next)
        if (Number.isFinite(parsed) && parsed > 0) {
          days = parsed
        }
        i++
      }
    } else if (tok.startsWith('--days=')) {
      const parsed = Number.parseFloat(tok.slice('--days='.length))
      if (Number.isFinite(parsed) && parsed > 0) {
        days = parsed
      }
    } else if (tok === '--html') {
      const next = tokens[i + 1]
      if (next && !next.startsWith('--')) {
        htmlOutputPath = next
        i++
      } else {
        htmlOutputPath = 'copilot-insights.html'
      }
    } else if (tok.startsWith('--html=')) {
      const val = tok.slice('--html='.length).trim()
      htmlOutputPath = val || 'copilot-insights.html'
    }
  }

  return {
    json,
    ...(days !== undefined ? { days } : {}),
    ...(htmlOutputPath !== undefined ? { htmlOutputPath } : {}),
  }
}

type InsightsRuntimeContext = LocalJsxCommandContext & {
  getSavedLogs?: () => LogOption[]
}

async function resolveSavedLogsForInsights(
  context: InsightsRuntimeContext,
): Promise<LogOption[]> {
  const provided = context.getSavedLogs?.()
  const rawLogs =
    provided ??
    (await loadMessageLogs(getCwd(), {
      includeWorktrees: true,
      limit: 50,
    }).catch(() => []))

  const hydrated = await Promise.all(
    rawLogs.slice(0, 50).map(async log => {
      if (log.isLite && log.fullPath && log.messages.length === 0) {
        return loadFullLog(log).catch(() => log)
      }
      return log
    }),
  )
  return hydrated
}

async function callInsightsCommand(
  args: string,
  context: LocalJsxCommandContext,
): Promise<LocalCommandResult> {
  const parsed = parseInsightsCommandArgs(args)
  const savedLogs = await resolveSavedLogsForInsights(
    context as InsightsRuntimeContext,
  )

  const report = analyzeSessionsInsights({
    currentMessages: context.messages,
    savedLogs,
    days: parsed.days,
  })

  if (parsed.json) {
    return {
      type: 'text',
      value: JSON.stringify(report, null, 2),
    }
  }

  const textSummary = renderInsightsTextSummary(report)

  if (parsed.htmlOutputPath) {
    const resolvedPath = resolve(getCwd(), parsed.htmlOutputPath)
    const htmlContent = renderInsightsHtmlReport(report)
    await mkdir(dirname(resolvedPath), { recursive: true })
    await writeFile(resolvedPath, htmlContent, 'utf8')
    return {
      type: 'text',
      value: `Wrote HTML analytics dashboard to ${resolvedPath}\n\n${textSummary}`,
    }
  }

  return {
    type: 'text',
    value: textSummary,
  }
}

export const insightsCommand: Command = {
  type: 'local',
  name: 'insights',
  description:
    'Analyze multi-session productivity metrics, tool frequency, and generate HTML reports',
  argumentHint: '[--days <n>] [--json] [--html [output.html]]',
  supportsNonInteractive: true,
  load: async () => ({ call: callInsightsCommand }),
}
