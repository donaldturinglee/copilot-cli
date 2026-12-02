import type { Message } from '../../types/message.js'
import { getAssistantMessageText } from '../../utilities/messages.js'

export const AGENT_SUMMARY_INTERVAL_MS = 30_000

export function summarizeSubagentProgress(
  messages: readonly Message[],
  maxLength = 100,
): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!
    if (m.type === 'assistant') {
      for (const block of m.message.content) {
        if (block.type === 'tool_use') {
          return `Running ${block.name}`.slice(0, maxLength)
        }
      }
      const text = getAssistantMessageText(m)?.replace(/\s+/g, ' ').trim()
      if (text) {
        return text.length > maxLength
          ? `${text.slice(0, maxLength - 1)}…`
          : text
      }
    }
  }
  return 'Working…'
}

export function startPeriodicAgentSummaryTicker(options: {
  getMessages: () => readonly Message[]
  onSummary: (summary: string) => void
  intervalMs?: number
}): () => void {
  const timer = setInterval(() => {
    const summary = summarizeSubagentProgress(options.getMessages())
    options.onSummary(summary)
  }, options.intervalMs ?? AGENT_SUMMARY_INTERVAL_MS)
  timer.unref?.()
  return () => clearInterval(timer)
}
