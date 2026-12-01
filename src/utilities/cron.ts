/**
 * Standard 5-field cron expression parser, next-run calculator, and
 * human-readable schedule formatter.
 *
 * Format: `minute hour day-of-month month day-of-week`
 * Field syntax: wildcard `*`, single `N`, step `*\/N` or `N-M/S`, range `N-M`,
 * and comma-separated lists `N,M,...`. Evaluated in the process's local timezone.
 */

export type CronFields = {
  minute: number[]
  hour: number[]
  dayOfMonth: number[]
  month: number[]
  dayOfWeek: number[]
}

export type CronValidationOutcome =
  | { valid: true; fields: CronFields }
  | { valid: false; error: string }

type FieldRange = { min: number; max: number }

const FIELD_RANGES: readonly FieldRange[] = [
  { min: 0, max: 59 }, // minute
  { min: 0, max: 23 }, // hour
  { min: 1, max: 31 }, // dayOfMonth
  { min: 1, max: 12 }, // month
  { min: 0, max: 6 }, // dayOfWeek (0 = Sunday; 7 accepted as Sunday alias)
]

// 8 years covers leap-day cycles including century non-leap years (e.g. 2097 -> 2104)
// while terminating quickly on impossible calendar dates like Feb 30/31 or Apr 31.
const MAX_SEARCH_SPAN_MS = 8 * 366 * 24 * 60 * 60 * 1000
const MAX_SEARCH_ITERATIONS = 8 * 366 * 24 * 60

/**
 * Expands a single cron field token into a sorted deduplicated list of integers.
 * Returns `null` if any segment has invalid syntax or out-of-bounds values.
 */
function expandField(field: string, range: FieldRange): number[] | null {
  if (!field) return null
  const { min, max } = range
  const isDow = min === 0 && max === 6
  const out = new Set<number>()

  for (const part of field.split(',')) {
    if (!part) return null

    // Wildcard `*` or step `*/S`
    const stepMatch = part.match(/^\*(?:\/(\d+))?$/)
    if (stepMatch) {
      const step = stepMatch[1] ? parseInt(stepMatch[1], 10) : 1
      if (step < 1) return null
      for (let i = min; i <= max; i += step) {
        out.add(i)
      }
      continue
    }

    // Range `N-M` or stepped range `N-M/S`
    const rangeMatch = part.match(/^(\d+)-(\d+)(?:\/(\d+))?$/)
    if (rangeMatch) {
      const lo = parseInt(rangeMatch[1]!, 10)
      const hi = parseInt(rangeMatch[2]!, 10)
      const step = rangeMatch[3] ? parseInt(rangeMatch[3], 10) : 1
      const effMax = isDow ? 7 : max
      if (lo > hi || step < 1 || lo < min || hi > effMax) return null
      for (let i = lo; i <= hi; i += step) {
        out.add(isDow && i === 7 ? 0 : i)
      }
      continue
    }

    // Plain integer `N`
    const singleMatch = part.match(/^\d+$/)
    if (singleMatch) {
      let n = parseInt(part, 10)
      if (isDow && n === 7) n = 0
      if (n < min || n > max) return null
      out.add(n)
      continue
    }

    return null
  }

  if (out.size === 0) return null
  return Array.from(out).sort((a, b) => a - b)
}

/**
 * Parses a 5-field cron expression into sorted numeric field arrays.
 * Returns `null` if the expression is malformed or out of range.
 */
export function parseCronExpression(expr: string): CronFields | null {
  const trimmed = expr.trim()
  if (!trimmed) return null
  const parts = trimmed.split(/\s+/)
  if (parts.length !== 5) return null

  const expanded: number[][] = []
  for (let i = 0; i < 5; i++) {
    const result = expandField(parts[i]!, FIELD_RANGES[i]!)
    if (!result) return null
    expanded.push(result)
  }

  return {
    minute: expanded[0]!,
    hour: expanded[1]!,
    dayOfMonth: expanded[2]!,
    month: expanded[3]!,
    dayOfWeek: expanded[4]!,
  }
}

/**
 * Computes the next `Date` strictly after `from` matching `fields` in the
 * process's local timezone.
 *
 * Standard vixie-cron semantics: when both `dayOfMonth` and `dayOfWeek` are
 * constrained (neither covers the full range), a date matches if EITHER matches.
 */
export function computeNextCronRun(
  fields: CronFields,
  from: Date,
): Date | null {
  const minuteSet = new Set(fields.minute)
  const hourSet = new Set(fields.hour)
  const domSet = new Set(fields.dayOfMonth)
  const monthSet = new Set(fields.month)
  const dowSet = new Set(fields.dayOfWeek)

  const domWild = fields.dayOfMonth.length === 31
  const dowWild = fields.dayOfWeek.length === 7

  // Round strictly up to the next whole minute after `from`.
  const t = new Date(from.getTime())
  t.setSeconds(0, 0)
  t.setMinutes(t.getMinutes() + 1)

  const maxTimeMs = from.getTime() + MAX_SEARCH_SPAN_MS

  for (let i = 0; i < MAX_SEARCH_ITERATIONS; i++) {
    if (t.getTime() > maxTimeMs) {
      return null
    }

    const month = t.getMonth() + 1
    if (!monthSet.has(month)) {
      t.setMonth(t.getMonth() + 1, 1)
      t.setHours(0, 0, 0, 0)
      continue
    }

    const dom = t.getDate()
    const dow = t.getDay()
    const dayMatches =
      domWild && dowWild
        ? true
        : domWild
          ? dowSet.has(dow)
          : dowWild
            ? domSet.has(dom)
            : domSet.has(dom) || dowSet.has(dow)

    if (!dayMatches) {
      t.setDate(t.getDate() + 1)
      t.setHours(0, 0, 0, 0)
      continue
    }

    if (!hourSet.has(t.getHours())) {
      t.setHours(t.getHours() + 1, 0, 0, 0)
      continue
    }

    if (!minuteSet.has(t.getMinutes())) {
      t.setMinutes(t.getMinutes() + 1)
      continue
    }

    return t
  }

  return null
}

/**
 * Validates both cron syntax and calendar satisfiability (rejecting impossible
 * dates such as `0 0 31 2 *`).
 */
export function validateCronExpression(
  expr: string,
  referenceDate: Date = new Date(),
): CronValidationOutcome {
  const fields = parseCronExpression(expr)
  if (!fields) {
    return {
      valid: false,
      error: `Invalid cron expression '${expr}'. Expected 5 fields: M H DoM Mon DoW.`,
    }
  }
  if (computeNextCronRun(fields, referenceDate) === null) {
    return {
      valid: false,
      error: `Cron expression '${expr}' does not match any valid calendar date.`,
    }
  }
  return { valid: true, fields }
}

const DAY_NAMES: readonly string[] = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
]

function formatLocalTime(minute: number, hour: number): string {
  // Fixed January 1 date avoids spring-forward DST rollover gaps.
  const d = new Date(2000, 0, 1, hour, minute)
  return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
}

function formatUtcTimeAsLocal(minute: number, hour: number): string {
  const d = new Date()
  d.setUTCHours(hour, minute, 0, 0)
  return d.toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  })
}

/**
 * Converts common 5-field cron patterns into human-readable summaries, falling
 * back to the raw cron expression for complex schedules.
 */
export function cronToHuman(cron: string, opts?: { utc?: boolean }): string {
  const utc = opts?.utc ?? false
  const parts = cron.trim().split(/\s+/)
  if (parts.length !== 5) return cron

  const [minute, hour, dayOfMonth, month, dayOfWeek] = parts as [
    string,
    string,
    string,
    string,
    string,
  ]

  // Every minute: `* * * * *`
  if (
    minute === '*' &&
    hour === '*' &&
    dayOfMonth === '*' &&
    month === '*' &&
    dayOfWeek === '*'
  ) {
    return 'Every minute'
  }

  // Every N minutes: `*/N * * * *`
  const everyMinMatch = minute.match(/^\*\/(\d+)$/)
  if (
    everyMinMatch &&
    hour === '*' &&
    dayOfMonth === '*' &&
    month === '*' &&
    dayOfWeek === '*'
  ) {
    const n = parseInt(everyMinMatch[1]!, 10)
    return n === 1 ? 'Every minute' : `Every ${n} minutes`
  }

  // Every hour: `M * * * *`
  if (
    /^\d+$/.test(minute) &&
    hour === '*' &&
    dayOfMonth === '*' &&
    month === '*' &&
    dayOfWeek === '*'
  ) {
    const m = parseInt(minute, 10)
    if (m === 0) return 'Every hour'
    return `Every hour at :${m.toString().padStart(2, '0')}`
  }

  // Every N hours: `M */N * * *`
  const everyHourMatch = hour.match(/^\*\/(\d+)$/)
  if (
    /^\d+$/.test(minute) &&
    everyHourMatch &&
    dayOfMonth === '*' &&
    month === '*' &&
    dayOfWeek === '*'
  ) {
    const n = parseInt(everyHourMatch[1]!, 10)
    const m = parseInt(minute, 10)
    const suffix = m === 0 ? '' : ` at :${m.toString().padStart(2, '0')}`
    return n === 1 ? `Every hour${suffix}` : `Every ${n} hours${suffix}`
  }

  if (!/^\d+$/.test(minute) || !/^\d+$/.test(hour)) return cron
  const m = parseInt(minute, 10)
  const h = parseInt(hour, 10)
  const fmtTime = utc ? formatUtcTimeAsLocal : formatLocalTime

  // Daily at specific time: `M H * * *`
  if (dayOfMonth === '*' && month === '*' && dayOfWeek === '*') {
    return `Every day at ${fmtTime(m, h)}`
  }

  // Specific day of week: `M H * * D`
  if (dayOfMonth === '*' && month === '*' && /^\d$/.test(dayOfWeek)) {
    const dayIndex = parseInt(dayOfWeek, 10) % 7
    let dayName: string | undefined
    if (utc) {
      const ref = new Date()
      const daysToAdd = (dayIndex - ref.getUTCDay() + 7) % 7
      ref.setUTCDate(ref.getUTCDate() + daysToAdd)
      ref.setUTCHours(h, m, 0, 0)
      dayName = DAY_NAMES[ref.getDay()]
    } else {
      dayName = DAY_NAMES[dayIndex]
    }
    if (dayName) return `Every ${dayName} at ${fmtTime(m, h)}`
  }

  // Weekdays: `M H * * 1-5`
  if (dayOfMonth === '*' && month === '*' && dayOfWeek === '1-5') {
    return `Weekdays at ${fmtTime(m, h)}`
  }

  return cron
}
