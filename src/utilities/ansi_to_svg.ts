export type AnsiRgbTuple = [number, number, number]

export type AnsiColorTheme = 'dark' | 'light'

export type AnsiStyledSpan = {
  text: string
  fg?: string
  bg?: string
  fgRgb?: AnsiRgbTuple
  bgRgb?: AnsiRgbTuple
  bold: boolean
  dim: boolean
  italic: boolean
  underline: boolean
  inverse: boolean
}

export type AnsiStyledLine = AnsiStyledSpan[]

export type RenderAnsiToSvgOptions = {
  title?: string
  columns?: number
  fontSize?: number
  theme?: AnsiColorTheme
}

const DARK_PALETTE_16: readonly AnsiRgbTuple[] = [
  [30, 30, 46], // 0 black
  [243, 139, 168], // 1 red
  [166, 227, 161], // 2 green
  [249, 226, 175], // 3 yellow
  [137, 180, 250], // 4 blue
  [203, 166, 247], // 5 magenta
  [148, 226, 213], // 6 cyan
  [186, 194, 222], // 7 white
  [88, 91, 112], // 8 bright black (gray)
  [255, 123, 156], // 9 bright red
  [185, 242, 178], // 10 bright green
  [255, 238, 191], // 11 bright yellow
  [163, 199, 255], // 12 bright blue
  [224, 191, 255], // 13 bright magenta
  [171, 245, 232], // 14 bright cyan
  [245, 247, 255], // 15 bright white
]

const LIGHT_PALETTE_16: readonly AnsiRgbTuple[] = [
  [36, 41, 47], // 0 black
  [207, 34, 46], // 1 red
  [26, 127, 55], // 2 green
  [154, 103, 0], // 3 yellow
  [9, 105, 218], // 4 blue
  [130, 80, 223], // 5 magenta
  [27, 124, 131], // 6 cyan
  [110, 119, 129], // 7 white
  [87, 96, 106], // 8 bright black
  [250, 69, 73], // 9 bright red
  [45, 164, 78], // 10 bright green
  [191, 135, 0], // 11 bright yellow
  [33, 139, 255], // 12 bright blue
  [164, 117, 249], // 13 bright magenta
  [49, 146, 170], // 14 bright cyan
  [36, 41, 47], // 15 bright white (dark ink on light paper)
]

const CUBE_LEVELS = [0, 95, 135, 175, 215, 255] as const

export function rgbToHex(rgb: AnsiRgbTuple): string {
  const [r, g, b] = rgb.map(v =>
    Math.max(0, Math.min(255, Math.round(v)))
      .toString(16)
      .padStart(2, '0'),
  )
  return `#${r}${g}${b}`
}

export function ansi256ToRgb(
  code: number,
  theme: AnsiColorTheme = 'dark',
): AnsiRgbTuple {
  const idx = Math.max(0, Math.min(255, Math.trunc(code)))
  const palette = theme === 'light' ? LIGHT_PALETTE_16 : DARK_PALETTE_16
  if (idx < 16) {
    const base = palette[idx]!
    return [base[0], base[1], base[2]]
  }
  if (idx < 232) {
    const cube = idx - 16
    const r = CUBE_LEVELS[Math.floor(cube / 36) % 6]!
    const g = CUBE_LEVELS[Math.floor(cube / 6) % 6]!
    const b = CUBE_LEVELS[cube % 6]!
    return [r, g, b]
  }
  const gray = 8 + (idx - 232) * 10
  return [gray, gray, gray]
}

type SgrState = {
  fgRgb?: AnsiRgbTuple
  bgRgb?: AnsiRgbTuple
  bold: boolean
  dim: boolean
  italic: boolean
  underline: boolean
  inverse: boolean
}

function createDefaultSgrState(): SgrState {
  return {
    fgRgb: undefined,
    bgRgb: undefined,
    bold: false,
    dim: false,
    italic: false,
    underline: false,
    inverse: false,
  }
}

function clampByte(n: number): number {
  return Math.max(0, Math.min(255, Math.trunc(n)))
}

function applySgrParameters(
  state: SgrState,
  rawParams: string,
  theme: AnsiColorTheme,
): void {
  const palette = theme === 'light' ? LIGHT_PALETTE_16 : DARK_PALETTE_16
  if (!rawParams) {
    Object.assign(state, createDefaultSgrState())
    return
  }

  // Normalize colon-delimited subparameters (e.g. 38:5:208 or 38:2:255:128:0)
  const tokens = rawParams.split(/[;:]/).map(t => {
    const parsed = Number.parseInt(t, 10)
    return Number.isFinite(parsed) ? parsed : 0
  })

  for (let i = 0; i < tokens.length; i++) {
    const code = tokens[i]!
    if (code === 0) {
      Object.assign(state, createDefaultSgrState())
    } else if (code === 1) {
      state.bold = true
    } else if (code === 2) {
      state.dim = true
    } else if (code === 3) {
      state.italic = true
    } else if (code === 4) {
      state.underline = true
    } else if (code === 7) {
      state.inverse = true
    } else if (code === 22) {
      state.bold = false
      state.dim = false
    } else if (code === 23) {
      state.italic = false
    } else if (code === 24) {
      state.underline = false
    } else if (code === 27) {
      state.inverse = false
    } else if (code >= 30 && code <= 37) {
      const c = palette[code - 30]!
      state.fgRgb = [c[0], c[1], c[2]]
    } else if (code === 39) {
      state.fgRgb = undefined
    } else if (code >= 40 && code <= 47) {
      const c = palette[code - 40]!
      state.bgRgb = [c[0], c[1], c[2]]
    } else if (code === 49) {
      state.bgRgb = undefined
    } else if (code >= 90 && code <= 97) {
      const c = palette[code - 90 + 8]!
      state.fgRgb = [c[0], c[1], c[2]]
    } else if (code >= 100 && code <= 107) {
      const c = palette[code - 100 + 8]!
      state.bgRgb = [c[0], c[1], c[2]]
    } else if (code === 38 || code === 48) {
      const isFg = code === 38
      const mode = tokens[i + 1]
      if (mode === 5 && i + 2 < tokens.length) {
        const rgb = ansi256ToRgb(tokens[i + 2]!, theme)
        if (isFg) state.fgRgb = rgb
        else state.bgRgb = rgb
        i += 2
      } else if (mode === 2 && i + 4 < tokens.length) {
        const rgb: AnsiRgbTuple = [
          clampByte(tokens[i + 2]!),
          clampByte(tokens[i + 3]!),
          clampByte(tokens[i + 4]!),
        ]
        if (isFg) state.fgRgb = rgb
        else state.bgRgb = rgb
        i += 4
      }
    }
  }
}

function buildSpanFromState(
  text: string,
  state: SgrState,
  defaultFg: AnsiRgbTuple,
  defaultBg: AnsiRgbTuple,
): AnsiStyledSpan {
  let effectiveFg = state.fgRgb
  let effectiveBg = state.bgRgb

  if (state.inverse) {
    const resolvedFg = effectiveFg ?? defaultFg
    const resolvedBg = effectiveBg ?? defaultBg
    effectiveFg = resolvedBg
    effectiveBg = resolvedFg
  }

  return {
    text,
    ...(effectiveFg
      ? { fg: rgbToHex(effectiveFg), fgRgb: [effectiveFg[0], effectiveFg[1], effectiveFg[2]] }
      : {}),
    ...(effectiveBg
      ? { bg: rgbToHex(effectiveBg), bgRgb: [effectiveBg[0], effectiveBg[1], effectiveBg[2]] }
      : {}),
    bold: state.bold,
    dim: state.dim,
    italic: state.italic,
    underline: state.underline,
    inverse: state.inverse,
  }
}

function sameSpanStyle(a: AnsiStyledSpan, b: AnsiStyledSpan): boolean {
  return (
    a.fg === b.fg &&
    a.bg === b.bg &&
    a.bold === b.bold &&
    a.dim === b.dim &&
    a.italic === b.italic &&
    a.underline === b.underline &&
    a.inverse === b.inverse
  )
}

export function getAnsiThemeDefaults(theme: AnsiColorTheme = 'dark'): {
  defaultFgRgb: AnsiRgbTuple
  defaultBgRgb: AnsiRgbTuple
  chromeBgHex: string
  borderHex: string
  titleHex: string
} {
  if (theme === 'light') {
    return {
      defaultFgRgb: [36, 41, 47],
      defaultBgRgb: [250, 250, 250],
      chromeBgHex: '#eaeef2',
      borderHex: '#d0d7de',
      titleHex: '#57606a',
    }
  }
  return {
    defaultFgRgb: [205, 214, 244],
    defaultBgRgb: [30, 30, 46],
    chromeBgHex: '#181825',
    borderHex: '#313244',
    titleHex: '#a6adc8',
  }
}

export function parseAnsiStyledLines(
  ansiText: string,
  opts?: { theme?: AnsiColorTheme },
): AnsiStyledLine[] {
  const theme = opts?.theme ?? 'dark'
  const { defaultFgRgb, defaultBgRgb } = getAnsiThemeDefaults(theme)

  // Strip OSC sequences (\x1b]...\x07 or \x1b]...\x1b\\) and normalize CRLF / tabs
  const cleaned = ansiText
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\t/g, '    ')

  const state = createDefaultSgrState()
  const lines: AnsiStyledLine[] = [[]]

  const pushText = (chunk: string) => {
    if (!chunk) return
    const parts = chunk.split('\n')
    for (let p = 0; p < parts.length; p++) {
      const part = parts[p]!
      if (part.length > 0) {
        const currentLine = lines[lines.length - 1]!
        const span = buildSpanFromState(part, state, defaultFgRgb, defaultBgRgb)
        const prev = currentLine[currentLine.length - 1]
        if (prev && sameSpanStyle(prev, span)) {
          prev.text += span.text
        } else {
          currentLine.push(span)
        }
      }
      if (p < parts.length - 1) {
        lines.push([])
      }
    }
  }

  // Match CSI escape sequences: \x1b[ <params> <finalByte>
  const csiRegex = /\x1b\[([0-9;:?]*)([A-Za-z])/g
  let lastIndex = 0
  let match: RegExpExecArray | null

  while ((match = csiRegex.exec(cleaned)) !== null) {
    if (match.index > lastIndex) {
      pushText(cleaned.slice(lastIndex, match.index))
    }
    const params = match[1] ?? ''
    const finalByte = match[2]
    if (finalByte === 'm') {
      applySgrParameters(state, params, theme)
    }
    lastIndex = match.index + match[0].length
  }

  if (lastIndex < cleaned.length) {
    pushText(cleaned.slice(lastIndex))
  }

  return lines
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

export function renderAnsiToSvg(
  ansiText: string,
  opts?: RenderAnsiToSvgOptions,
): string {
  const theme = opts?.theme ?? 'dark'
  const fontSize = Math.max(8, opts?.fontSize ?? 14)
  const charWidth = Number((fontSize * 0.6).toFixed(2))
  const lineHeight = Math.round(fontSize * 1.45)
  const paddingX = 18
  const paddingY = 16
  const headerHeight = 36

  const { defaultFgRgb, defaultBgRgb, chromeBgHex, borderHex, titleHex } =
    getAnsiThemeDefaults(theme)
  const defaultFgHex = rgbToHex(defaultFgRgb)
  const defaultBgHex = rgbToHex(defaultBgRgb)

  const lines = parseAnsiStyledLines(ansiText, { theme })
  const maxDetectedCols = lines.reduce(
    (max, line) =>
      Math.max(
        max,
        line.reduce((acc, s) => acc + Array.from(s.text).length, 0),
      ),
    1,
  )
  const columns = opts?.columns ?? Math.max(40, maxDetectedCols)

  const svgWidth = Math.ceil(columns * charWidth + paddingX * 2)
  const contentHeight = Math.max(1, lines.length) * lineHeight + paddingY * 2
  const svgHeight = headerHeight + contentHeight

  const bgRects: string[] = []
  const textRows: string[] = []

  for (let rowIdx = 0; rowIdx < lines.length; rowIdx++) {
    const line = lines[rowIdx]!
    const rowTop = headerHeight + paddingY + rowIdx * lineHeight
    const baselineY = Number((rowTop + fontSize * 1.05).toFixed(2))
    let colOffset = 0
    const tspans: string[] = []

    for (const span of line) {
      if (!span.text) continue
      const chars = Array.from(span.text)
      const remaining = Math.max(0, columns - colOffset)
      if (remaining === 0) break
      const clippedText =
        opts?.columns !== undefined && chars.length > remaining
          ? chars.slice(0, remaining).join('')
          : span.text
      const spanLen = Array.from(clippedText).length

      if (span.bg) {
        const rx = Number((paddingX + colOffset * charWidth).toFixed(2))
        const rw = Number((spanLen * charWidth).toFixed(2))
        bgRects.push(
          `    <rect x="${rx}" y="${rowTop}" width="${rw}" height="${lineHeight}" fill="${span.bg}" />`,
        )
      }

      const attrs: string[] = []
      attrs.push(`fill="${span.fg ?? defaultFgHex}"`)
      if (span.bold) attrs.push('font-weight="bold"')
      if (span.italic) attrs.push('font-style="italic"')
      if (span.underline) attrs.push('text-decoration="underline"')
      if (span.dim) attrs.push('fill-opacity="0.65"')

      tspans.push(`<tspan ${attrs.join(' ')}>${escapeXml(clippedText)}</tspan>`)
      colOffset += spanLen
    }

    if (tspans.length > 0) {
      textRows.push(
        `    <text x="${paddingX}" y="${baselineY}" xml:space="preserve">${tspans.join('')}</text>`,
      )
    }
  }

  const titleMarkup = opts?.title
    ? `\n    <text x="${(svgWidth / 2).toFixed(1)}" y="23" text-anchor="middle" fill="${titleHex}" font-family="'JetBrains Mono', 'Cascadia Mono', Consolas, monospace" font-size="12" font-weight="600">${escapeXml(opts.title)}</text>`
    : ''

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${svgWidth} ${svgHeight}" width="${svgWidth}" height="${svgHeight}">`,
    `  <rect x="0.5" y="0.5" width="${svgWidth - 1}" height="${svgHeight - 1}" rx="10" ry="10" fill="${defaultBgHex}" stroke="${borderHex}" stroke-width="1" />`,
    `  <g class="terminal-chrome">`,
    `    <path d="M 1 10 A 9 9 0 0 1 10 1 L ${svgWidth - 10} 1 A 9 9 0 0 1 ${svgWidth - 1} 10 L ${svgWidth - 1} ${headerHeight} L 1 ${headerHeight} Z" fill="${chromeBgHex}" />`,
    `    <line x1="1" y1="${headerHeight}" x2="${svgWidth - 1}" y2="${headerHeight}" stroke="${borderHex}" stroke-width="1" />`,
    `    <circle cx="20" cy="18" r="6" fill="#ff5f56" />`,
    `    <circle cx="40" cy="18" r="6" fill="#ffbd2e" />`,
    `    <circle cx="60" cy="18" r="6" fill="#27c93f" />${titleMarkup}`,
    `  </g>`,
    `  <g class="terminal-bg">`,
    ...bgRects,
    `  </g>`,
    `  <g class="terminal-text" font-family="'JetBrains Mono', 'Fira Code', 'Cascadia Mono', Consolas, monospace" font-size="${fontSize}">`,
    ...textRows,
    `  </g>`,
    `</svg>`,
  ].join('\n')
}
