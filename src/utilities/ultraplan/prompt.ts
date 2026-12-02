export const ULTRAPLAN_KEYWORD = 'ultraplan'
export const ULTRAPLAN_TELEPORT_SENTINEL = '__ULTRAPLAN_TELEPORT_LOCAL__'
export const ULTRAPLAN_TIMEOUT_MS = 30 * 60 * 1000

const ULTRAPLAN_WORD_RE = /(?<![/\w`])ultraplan\b(?!`)/gi
const QUOTED_SPAN_RE = /"[^"\n]*"|'[^'\n]*'/g
const QUESTION_START_RE =
  /^\s*(?:what|whats|what's|how|why|when|where|who|can|could|does|do|is|are|explain|tell\s+me|show\s+me)\b[^.!]*\b(?:is\s+)?ultraplan\b/i

export function findUltraplanKeywordPositions(
  text: string,
): Array<{ word: string; start: number; end: number }> {
  if (!text || QUESTION_START_RE.test(text)) {
    return []
  }

  const quotedSpans: Array<[number, number]> = []
  for (const qm of text.matchAll(QUOTED_SPAN_RE)) {
    if (qm.index !== undefined) {
      quotedSpans.push([qm.index, qm.index + qm[0].length])
    }
  }

  const matches: Array<{ word: string; start: number; end: number }> = []
  for (const m of text.matchAll(ULTRAPLAN_WORD_RE)) {
    if (m.index === undefined) continue
    const start = m.index
    const end = start + m[0].length
    const insideQuotes = quotedSpans.some(
      ([qs, qe]) => start >= qs && end <= qe,
    )
    if (!insideQuotes) {
      matches.push({ word: m[0], start, end })
    }
  }
  return matches
}

export function hasUltraplanKeyword(text: string): boolean {
  return findUltraplanKeywordPositions(text).length > 0
}

export function replaceUltraplanKeyword(text: string): string {
  const positions = findUltraplanKeywordPositions(text)
  if (positions.length === 0) return text
  let out = ''
  let cursor = 0
  for (const pos of positions) {
    out += text.slice(cursor, pos.start) + 'plan'
    cursor = pos.end
  }
  out += text.slice(cursor)
  return out
}

export function buildUltraplanPrompt(
  blurb: string,
  options?: { seedPlan?: string },
): string {
  const sections: string[] = [
    'You are running an interactive Ultraplan session in Claude Code on the web.',
    'Explore the repository thoroughly before proposing changes:',
    '1. Map the affected architecture, types, and invariants across files.',
    '2. Identify edge cases, failure modes, and verification strategy.',
    '3. Draft a concrete, step-by-step implementation plan with exact file paths.',
    '4. When the plan is ready for user review, invoke `ExitPlanMode` with the full plan.',
    '5. Do NOT modify repository source files until `ExitPlanMode` is approved.',
  ]

  if (options?.seedPlan) {
    sections.push(
      `\nExisting local draft plan to refine and expand:\n<seed_plan>\n${options.seedPlan}\n</seed_plan>`,
    )
  }

  if (blurb.trim()) {
    sections.push(`\nTask to plan:\n${blurb.trim()}`)
  }

  return sections.join('\n')
}
