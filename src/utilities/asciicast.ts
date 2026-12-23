export type AsciicastEventType = 'o' | 'i' | 'm' | 'r'

export type AsciicastTheme = {
  fg?: string
  bg?: string
  palette?: string
}

export type AsciicastHeader = {
  version: 2
  width: number
  height: number
  timestamp?: number
  duration?: number
  idle_time_limit?: number
  command?: string
  title?: string
  env?: Record<string, string>
  theme?: AsciicastTheme
}

export type AsciicastEvent = {
  time: number
  type: AsciicastEventType
  data: string
}

export type AsciicastEventTuple = [
  time: number,
  type: AsciicastEventType,
  data: string,
]

export type AsciicastDocument = {
  header: AsciicastHeader
  events: AsciicastEvent[]
}

function normalizeEvent(
  ev: AsciicastEvent | AsciicastEventTuple,
): AsciicastEvent {
  if (Array.isArray(ev)) {
    return {
      time: ev[0],
      type: ev[1],
      data: ev[2],
    }
  }
  return ev
}

export function serializeAsciicast(
  header: AsciicastHeader,
  events: readonly (AsciicastEvent | AsciicastEventTuple)[],
): string {
  const normalizedHeader: AsciicastHeader = {
    ...header,
    version: 2,
  }
  const lines: string[] = [JSON.stringify(normalizedHeader)]
  for (const rawEv of events) {
    const ev = normalizeEvent(rawEv)
    const roundedTime = Number(Math.max(0, ev.time).toFixed(6))
    lines.push(JSON.stringify([roundedTime, ev.type, ev.data]))
  }
  return `${lines.join('\n')}\n`
}

export function parseAsciicast(raw: string): AsciicastDocument {
  const nonEmptyLines = raw
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean)

  if (nonEmptyLines.length === 0) {
    throw new Error('Invalid asciicast: empty input.')
  }

  const parsedHeader = JSON.parse(nonEmptyLines[0]!) as Record<string, unknown>
  if (parsedHeader['version'] !== 2) {
    throw new Error(
      `Unsupported asciicast version: expected 2, received ${String(parsedHeader['version'])}`,
    )
  }
  const width =
    typeof parsedHeader['width'] === 'number' && parsedHeader['width'] > 0
      ? Math.trunc(parsedHeader['width'])
      : 80
  const height =
    typeof parsedHeader['height'] === 'number' && parsedHeader['height'] > 0
      ? Math.trunc(parsedHeader['height'])
      : 24

  const header: AsciicastHeader = {
    version: 2,
    width,
    height,
    ...(typeof parsedHeader['timestamp'] === 'number'
      ? { timestamp: parsedHeader['timestamp'] }
      : {}),
    ...(typeof parsedHeader['duration'] === 'number'
      ? { duration: parsedHeader['duration'] }
      : {}),
    ...(typeof parsedHeader['idle_time_limit'] === 'number'
      ? { idle_time_limit: parsedHeader['idle_time_limit'] }
      : {}),
    ...(typeof parsedHeader['command'] === 'string'
      ? { command: parsedHeader['command'] }
      : {}),
    ...(typeof parsedHeader['title'] === 'string'
      ? { title: parsedHeader['title'] }
      : {}),
    ...(parsedHeader['env'] && typeof parsedHeader['env'] === 'object'
      ? { env: parsedHeader['env'] as Record<string, string> }
      : {}),
    ...(parsedHeader['theme'] && typeof parsedHeader['theme'] === 'object'
      ? { theme: parsedHeader['theme'] as AsciicastTheme }
      : {}),
  }

  const events: AsciicastEvent[] = []
  for (let i = 1; i < nonEmptyLines.length; i++) {
    const tuple = JSON.parse(nonEmptyLines[i]!) as unknown
    if (
      !Array.isArray(tuple) ||
      tuple.length < 3 ||
      typeof tuple[0] !== 'number' ||
      typeof tuple[1] !== 'string' ||
      typeof tuple[2] !== 'string'
    ) {
      throw new Error(`Invalid asciicast event on line ${i + 1}`)
    }
    const type = tuple[1]
    if (type !== 'o' && type !== 'i' && type !== 'm' && type !== 'r') {
      continue
    }
    events.push({
      time: tuple[0],
      type,
      data: tuple[2],
    })
  }

  return { header, events }
}

export type AsciicastRecorderOptions = {
  width?: number
  height?: number
  title?: string
  command?: string
  idleTimeLimit?: number
  env?: Record<string, string>
  theme?: AsciicastTheme
  now?: () => number
}

export class AsciicastRecorder {
  private width: number
  private height: number
  private readonly title?: string
  private readonly command?: string
  private readonly idleTimeLimit?: number
  private readonly env?: Record<string, string>
  private readonly theme?: AsciicastTheme
  private readonly now: () => number
  private startedAtMs: number | null = null
  private lastRawElapsedSec = 0
  private lastEffectiveSec = 0
  private startUnixTimestamp?: number
  private durationSec?: number
  private readonly events: AsciicastEvent[] = []

  constructor(options?: AsciicastRecorderOptions) {
    this.width = Math.max(1, Math.trunc(options?.width ?? 80))
    this.height = Math.max(1, Math.trunc(options?.height ?? 24))
    this.title = options?.title
    this.command = options?.command
    this.idleTimeLimit = options?.idleTimeLimit
    this.env = options?.env
    this.theme = options?.theme
    this.now = options?.now ?? (() => Date.now())
  }

  start(nowMs: number = this.now()): void {
    this.startedAtMs = nowMs
    this.startUnixTimestamp = Math.floor(nowMs / 1000)
    this.lastRawElapsedSec = 0
    this.lastEffectiveSec = 0
    this.durationSec = undefined
    this.events.length = 0
  }

  private computeEventTimeSeconds(nowMs: number): number {
    if (this.startedAtMs === null) {
      this.start(nowMs)
    }
    const rawElapsed = Math.max(0, (nowMs - this.startedAtMs!) / 1000)
    const delta = Math.max(0, rawElapsed - this.lastRawElapsedSec)
    const clampedDelta =
      this.idleTimeLimit !== undefined && this.idleTimeLimit > 0
        ? Math.min(delta, this.idleTimeLimit)
        : delta
    const effective = this.lastEffectiveSec + clampedDelta
    this.lastRawElapsedSec = rawElapsed
    this.lastEffectiveSec = effective
    return effective
  }

  recordOutput(data: string, nowMs: number = this.now()): void {
    const time = this.computeEventTimeSeconds(nowMs)
    this.events.push({ time, type: 'o', data })
  }

  recordInput(data: string, nowMs: number = this.now()): void {
    const time = this.computeEventTimeSeconds(nowMs)
    this.events.push({ time, type: 'i', data })
  }

  recordMarker(label: string, nowMs: number = this.now()): void {
    const time = this.computeEventTimeSeconds(nowMs)
    this.events.push({ time, type: 'm', data: label })
  }

  recordResize(
    width: number,
    height: number,
    nowMs: number = this.now(),
  ): void {
    const w = Math.max(1, Math.trunc(width))
    const h = Math.max(1, Math.trunc(height))
    const time = this.computeEventTimeSeconds(nowMs)
    this.events.push({ time, type: 'r', data: `${w}x${h}` })
  }

  stop(nowMs: number = this.now()): AsciicastDocument {
    const endSec = this.computeEventTimeSeconds(nowMs)
    this.durationSec = Number(endSec.toFixed(6))
    return {
      header: this.getHeader(),
      events: this.getEvents(),
    }
  }

  getHeader(): AsciicastHeader {
    return {
      version: 2,
      width: this.width,
      height: this.height,
      ...(this.startUnixTimestamp !== undefined
        ? { timestamp: this.startUnixTimestamp }
        : {}),
      ...(this.durationSec !== undefined ? { duration: this.durationSec } : {}),
      ...(this.idleTimeLimit !== undefined
        ? { idle_time_limit: this.idleTimeLimit }
        : {}),
      ...(this.command ? { command: this.command } : {}),
      ...(this.title ? { title: this.title } : {}),
      ...(this.env ? { env: { ...this.env } } : {}),
      ...(this.theme ? { theme: { ...this.theme } } : {}),
    }
  }

  getEvents(): AsciicastEvent[] {
    return this.events.map(e => ({ ...e }))
  }

  serialize(): string {
    return serializeAsciicast(this.getHeader(), this.events)
  }
}

type VirtualCell = {
  ch: string
  sgr: string
}

/**
 * Steps through an asciicast recording up to `timestampSeconds` (inclusive) and
 * renders the virtual terminal screen state at that instant.
 */
export function renderAsciicastAtTimestamp(
  source:
    | string
    | {
        header: AsciicastHeader
        events: readonly (AsciicastEvent | AsciicastEventTuple)[]
      },
  timestampSeconds: number,
  options?: { preserveAnsi?: boolean },
): string {
  const doc =
    typeof source === 'string'
      ? parseAsciicast(source)
      : {
          header: source.header,
          events: source.events.map(normalizeEvent),
        }

  let cols = Math.max(1, doc.header.width)
  let rows = Math.max(1, doc.header.height)
  const preserveAnsi = options?.preserveAnsi ?? false

  const makeRow = (w: number): VirtualCell[] =>
    Array.from({ length: w }, () => ({ ch: ' ', sgr: '' }))

  let grid: VirtualCell[][] = Array.from({ length: rows }, () => makeRow(cols))
  let cursorRow = 0
  let cursorCol = 0
  let currentSgr = ''

  const scrollUpIfNeeded = () => {
    while (cursorRow >= rows) {
      grid.shift()
      grid.push(makeRow(cols))
      cursorRow -= 1
    }
  }

  const resizeGrid = (nextCols: number, nextRows: number) => {
    const newGrid: VirtualCell[][] = Array.from({ length: nextRows }, (_, r) => {
      const oldRow = grid[r]
      return Array.from({ length: nextCols }, (__, c) =>
        oldRow && c < oldRow.length ? { ...oldRow[c]! } : { ch: ' ', sgr: '' },
      )
    })
    cols = nextCols
    rows = nextRows
    grid = newGrid
    cursorRow = Math.min(cursorRow, rows - 1)
    cursorCol = Math.min(cursorCol, cols - 1)
  }

  const putChar = (ch: string) => {
    if (cursorCol >= cols) {
      cursorCol = 0
      cursorRow += 1
      scrollUpIfNeeded()
    }
    scrollUpIfNeeded()
    grid[cursorRow]![cursorCol] = { ch, sgr: currentSgr }
    cursorCol += 1
  }

  const feedOutput = (data: string) => {
    const strippedOsc = data.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    let i = 0
    while (i < strippedOsc.length) {
      const ch = strippedOsc[i]!
      if (ch === '\x1b' && strippedOsc[i + 1] === '[') {
        const match = /^\x1b\[([0-9;:?]*)([A-Za-z])/.exec(
          strippedOsc.slice(i),
        )
        if (match) {
          const params = match[1] ?? ''
          const cmd = match[2]!
          if (cmd === 'm') {
            if (!params || params === '0') {
              currentSgr = ''
            } else {
              currentSgr += `\x1b[${params}m`
            }
          } else if (cmd === 'H' || cmd === 'f') {
            const [rStr, cStr] = params.split(';')
            const r = Math.max(1, Number.parseInt(rStr || '1', 10) || 1)
            const c = Math.max(1, Number.parseInt(cStr || '1', 10) || 1)
            cursorRow = Math.min(rows - 1, r - 1)
            cursorCol = Math.min(cols - 1, c - 1)
          } else if (cmd === 'J') {
            const mode = Number.parseInt(params || '0', 10) || 0
            if (mode === 2 || mode === 3) {
              grid = Array.from({ length: rows }, () => makeRow(cols))
            } else if (mode === 0) {
              for (let c = cursorCol; c < cols; c++) {
                grid[cursorRow]![c] = { ch: ' ', sgr: '' }
              }
              for (let r = cursorRow + 1; r < rows; r++) {
                grid[r] = makeRow(cols)
              }
            }
          } else if (cmd === 'K') {
            const mode = Number.parseInt(params || '0', 10) || 0
            if (mode === 0) {
              for (let c = cursorCol; c < cols; c++) {
                grid[cursorRow]![c] = { ch: ' ', sgr: '' }
              }
            } else if (mode === 1) {
              for (let c = 0; c <= Math.min(cursorCol, cols - 1); c++) {
                grid[cursorRow]![c] = { ch: ' ', sgr: '' }
              }
            } else if (mode === 2) {
              grid[cursorRow] = makeRow(cols)
            }
          } else if (cmd === 'A') {
            const n = Math.max(1, Number.parseInt(params || '1', 10) || 1)
            cursorRow = Math.max(0, cursorRow - n)
          } else if (cmd === 'B') {
            const n = Math.max(1, Number.parseInt(params || '1', 10) || 1)
            cursorRow = Math.min(rows - 1, cursorRow + n)
          } else if (cmd === 'C') {
            const n = Math.max(1, Number.parseInt(params || '1', 10) || 1)
            cursorCol = Math.min(cols - 1, cursorCol + n)
          } else if (cmd === 'D') {
            const n = Math.max(1, Number.parseInt(params || '1', 10) || 1)
            cursorCol = Math.max(0, cursorCol - n)
          }
          i += match[0].length
          continue
        }
      }

      if (ch === '\r') {
        cursorCol = 0
        i += 1
        continue
      }
      if (ch === '\n') {
        cursorRow += 1
        scrollUpIfNeeded()
        i += 1
        continue
      }
      if (ch === '\b') {
        cursorCol = Math.max(0, cursorCol - 1)
        i += 1
        continue
      }
      if (ch === '\t') {
        const nextStop = Math.min(cols, (Math.floor(cursorCol / 4) + 1) * 4)
        while (cursorCol < nextStop) {
          putChar(' ')
        }
        i += 1
        continue
      }

      const cp = strippedOsc.codePointAt(i)!
      const symbol = String.fromCodePoint(cp)
      putChar(symbol)
      i += symbol.length
    }
  }

  for (const ev of doc.events) {
    if (ev.time > timestampSeconds) {
      break
    }
    if (ev.type === 'o') {
      feedOutput(ev.data)
    } else if (ev.type === 'r') {
      const m = /^(\d+)x(\d+)$/i.exec(ev.data.trim())
      if (m) {
        const w = Number.parseInt(m[1]!, 10)
        const h = Number.parseInt(m[2]!, 10)
        if (w > 0 && h > 0) {
          resizeGrid(w, h)
        }
      }
    }
  }

  const renderedLines = grid.map(row => {
    let lastNonBlank = row.length - 1
    while (
      lastNonBlank >= 0 &&
      row[lastNonBlank]!.ch === ' ' &&
      row[lastNonBlank]!.sgr === ''
    ) {
      lastNonBlank -= 1
    }
    if (lastNonBlank < 0) return ''

    if (!preserveAnsi) {
      return row
        .slice(0, lastNonBlank + 1)
        .map(c => c.ch)
        .join('')
    }

    let lineStr = ''
    let activeSgr = ''
    for (let c = 0; c <= lastNonBlank; c++) {
      const cell = row[c]!
      if (cell.sgr !== activeSgr) {
        lineStr += '\x1b[0m' + cell.sgr
        activeSgr = cell.sgr
      }
      lineStr += cell.ch
    }
    if (activeSgr) {
      lineStr += '\x1b[0m'
    }
    return lineStr
  })

  while (
    renderedLines.length > 0 &&
    renderedLines[renderedLines.length - 1] === ''
  ) {
    renderedLines.pop()
  }

  return renderedLines.join('\n')
}
