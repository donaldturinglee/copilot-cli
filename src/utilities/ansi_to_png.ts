import { deflateSync } from 'zlib'
import {
  type AnsiRgbTuple,
  getAnsiThemeDefaults,
  parseAnsiStyledLines,
} from './ansi_to_svg.js'

export const GLYPH_WIDTH = 8
export const GLYPH_HEIGHT = 14

const PNG_SIGNATURE = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
])

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[n] = c >>> 0
  }
  return table
})()

function computeCrc32(bytes: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

function makePngChunk(type: string, payload: Buffer): Buffer {
  const chunk = Buffer.alloc(12 + payload.byteLength)
  chunk.writeUInt32BE(payload.byteLength, 0)
  chunk.write(type, 4, 4, 'ascii')
  if (payload.byteLength > 0) {
    payload.copy(chunk, 8)
  }
  const crc = computeCrc32(chunk.subarray(4, 8 + payload.byteLength))
  chunk.writeUInt32BE(crc, 8 + payload.byteLength)
  return chunk
}

/**
 * Pure-TypeScript standards-compliant RGBA PNG encoder using Node `zlib.deflateSync`,
 * IEEE 802.3 CRC32, and `IHDR` / `IDAT` / `IEND` chunks (zero native dependencies).
 */
export function encodeRgbaToPng(
  width: number,
  height: number,
  rgbaBuffer: Buffer | Uint8Array,
): Buffer {
  const w = Math.trunc(width)
  const h = Math.trunc(height)
  if (w <= 0 || h <= 0) {
    throw new RangeError(`Invalid PNG dimensions: ${width}x${height}`)
  }
  const expectedBytes = w * h * 4
  if (rgbaBuffer.byteLength < expectedBytes) {
    throw new RangeError(
      `RGBA buffer too small: expected at least ${expectedBytes} bytes, received ${rgbaBuffer.byteLength}`,
    )
  }

  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr[8] = 8 // 8 bits per channel
  ihdr[9] = 6 // Color type 6: Truecolor with Alpha (RGBA)
  ihdr[10] = 0 // Deflate compression
  ihdr[11] = 0 // Adaptive filtering
  ihdr[12] = 0 // Non-interlaced

  const rowStride = w * 4
  const filtered = Buffer.alloc(h * (1 + rowStride))
  for (let y = 0; y < h; y++) {
    const dstOffset = y * (1 + rowStride)
    filtered[dstOffset] = 0 // Filter type 0 (None)
    const srcOffset = y * rowStride
    filtered.set(
      rgbaBuffer.subarray(srcOffset, srcOffset + rowStride),
      dstOffset + 1,
    )
  }

  const compressedIdat = deflateSync(filtered, { level: 6 })

  return Buffer.concat([
    PNG_SIGNATURE,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', compressedIdat),
    makePngChunk('IEND', Buffer.alloc(0)),
  ])
}

/**
 * Compact 8x14 VGA-style monospace bitmap glyphs (14 rows × 1 byte MSB-left per glyph).
 * Each string is 28 hex characters (14 bytes).
 */
const BITMAP_FONT_8X14: Readonly<Record<string, string>> = {
  ' ': '0000000000000000000000000000',
  '!': '0000183c3c3c1818180018180000',
  '"': '0066666624000000000000000000',
  '#': '00006c6cfe6c6c6cfe6c6c000000',
  '$': '0018187cc6c2c07c0686c67c1818',
  '%': '00000000c2c60c183060c6860000',
  '&': '0000386c6c3876dccece76000000',
  "'": '0018181830000000000000000000',
  '(': '00000c183030303030180c000000',
  ')': '000030180c0c0c0c0c1830000000',
  '*': '00000000663cff3c660000000000',
  '+': '0000000018187e18180000000000',
  ',': '0000000000000000001818183000',
  '-': '000000000000fe00000000000000',
  '.': '0000000000000000000018180000',
  '/': '0000000002060c183060c0800000',
  '0': '00007cc6ceced6e6c6c67c000000',
  '1': '000018387818181818187e000000',
  '2': '00007cc6060c183060c6fe000000',
  '3': '00007cc606063c0606c67c000000',
  '4': '00000c1c3c6cccfe0c0c1e000000',
  '5': '0000fec0c0c0fc0606c67c000000',
  '6': '00003860c0c0fcc6c6c67c000000',
  '7': '0000fec6060c1830303030000000',
  '8': '00007cc6c6c67cc6c6c67c000000',
  '9': '00007cc6c6c67e06060c78000000',
  ':': '0000000018180000001818000000',
  ';': '0000000018180000001818300000',
  '<': '000000060c18306030180c060000',
  '=': '00000000007e00007e0000000000',
  '>': '0000006030180c060c1830600000',
  '?': '00007cc6c60c1818001818000000',
  '@': '00007cc6c6dededeccc07c000000',
  A: '000010386cc6c6fec6c6c6000000',
  B: '0000fc6666667c666666fc000000',
  C: '00003c66c2c0c0c0c2663c000000',
  D: '0000f86c66666666666cf8000000',
  E: '0000fe66626878686062fe000000',
  F: '0000fe66626878686060f0000000',
  G: '00003c66c2c0c0dec6663a000000',
  H: '0000c6c6c6c6fec6c6c6c6000000',
  I: '00003c181818181818183c000000',
  J: '00001e0c0c0c0c0cccccc8780000',
  K: '0000e6666c6c786c6c66e6000000',
  L: '0000f060606060606266fe000000',
  M: '0000c6eefefed6c6c6c6c6000000',
  N: '0000c6e6f6fedeces6c6c6000000'.replace('s', 'e'),
  O: '00007cc6c6c6c6c6c6c67c000000',
  P: '0000fc6666667c606060f0000000',
  Q: '00007cc6c6c6c6c6d6de7c0e0000',
  R: '0000fc6666667c6c6666e6000000',
  S: '00007cc6c660380cc6c67c000000',
  T: '00007e7e5a18181818183c000000',
  U: '0000c6c6c6c6c6c6c6c67c000000',
  V: '0000c6c6c6c6c6c66c3810000000',
  W: '0000c6c6c6c6d6fefeeec6000000',
  X: '0000c6c66c7c387c6cc6c6000000',
  Y: '0000666666663c1818183c000000',
  Z: '0000fec6860c183062c6fe000000',
  '[': '00003c303030303030303c000000',
  '\\': '0000000080c06030180c06020000',
  ']': '00003c0c0c0c0c0c0c0c3c000000',
  '^': '0010386cc6000000000000000000',
  _: '000000000000000000000000ff00',
  '`': '0030180c00000000000000000000',
  a: '0000000000780c7cccccccf60000',
  b: '0000e06060786c6666667c000000',
  c: '00000000007cc6c0c0c67c000000',
  d: '00001c0c0c3c6cccccccf6000000',
  e: '00000000007cc6fec0c67c000000',
  f: '0000386c6460f0606060f0000000',
  g: '000000000076ccccccc67e06c67c',
  h: '0000e060606c76666666e6000000',
  i: '000018180038181818183c000000',
  j: '00000606000e060606060666663c',
  k: '0000e06060666c786c66e6000000',
  l: '000038181818181818183c000000',
  m: '0000000000ecfed6d6d6c6000000',
  n: '0000000000dc6666666666000000',
  o: '00000000007cc6c6c6c67c000000',
  p: '0000000000dc6666667c6060f000',
  q: '000000000076cccccc7c0c0c1e00',
  r: '0000000000dc76666060f0000000',
  s: '00000000007cc660380cc67c0000',
  t: '0000103030fc303030361c000000',
  u: '0000000000ccccccccccc6000000',
  v: '0000000000c6c6c66c3810000000',
  w: '0000000000c6c6d6fefeee000000',
  x: '0000000000c66c38386cc6000000',
  y: '0000000000c6c6c6c67e060c7800',
  z: '0000000000fec6183062fe000000',
  '{': '00000e181818701818180e000000',
  '|': '0000181818180018181818000000',
  '}': '0000701818180e18181870000000',
  '~': '000076dc00000000000000000000',
  '█': 'ffffffffffffffffffffffffffff',
  '▓': 'aa55aa55aa55aa55aa55aa55aa55',
  '▒': '8822882288228822882288228822',
  '░': '8008800880088008800880088008',
  '▀': 'ffffffffffffff00000000000000',
  '▄': '00000000000000ffffffffffffff',
  '■': '0000007e7e7e7e7e7e7e00000000',
  '●': '0000003c7effffffff7e3c000000',
  '•': '0000000000183c3c180000000000',
  '─': '000000000000ff00000000000000',
  '│': '1818181818181818181818181818',
  '┌': '0000000000001f18181818181818',
  '┐': '000000000000f818181818181818',
  '└': '1818181818181f00000000000000',
  '┘': '181818181818f800000000000000',
  '├': '1818181818181f18181818181818',
  '┤': '181818181818f818181818181818',
  '┬': '000000000000ff18181818181818',
  '┴': '181818181818ff00000000000000',
  '┼': '181818181818ff18181818181818',
  '╭': '0000000000000f10181818181818',
  '╮': '000000000000f008181818181818',
  '╰': '1818181818100f00000000000000',
  '╯': '181818181808f000000000000000',
  '✓': '00000002060c18d8702000000000',
  '✗': '000000c66c38386cc60000000000',
  '→': '00000000080cff0c080000000000',
  '←': '000000001030ff30100000000000',
  '↑': '0000183c7e181818181800000000',
  '↓': '000018181818187e3c1800000000',
}

const FALLBACK_GLYPH_HEX = '00007e424242424242427e000000'

const decodedGlyphCache = new Map<string, Uint8Array>()

function getGlyphBitmap(ch: string): Uint8Array {
  const cached = decodedGlyphCache.get(ch)
  if (cached) return cached

  const hex = BITMAP_FONT_8X14[ch] ?? FALLBACK_GLYPH_HEX
  const rows = new Uint8Array(GLYPH_HEIGHT)
  for (let r = 0; r < GLYPH_HEIGHT; r++) {
    rows[r] = Number.parseInt(hex.slice(r * 2, r * 2 + 2), 16) || 0
  }
  decodedGlyphCache.set(ch, rows)
  return rows
}

export type RenderAnsiToPngOptions = {
  columns?: number
  padding?: number
  background?: AnsiRgbTuple
}

export function renderAnsiToPng(
  ansiText: string,
  opts?: RenderAnsiToPngOptions,
): Buffer {
  const padding = Math.max(0, Math.trunc(opts?.padding ?? 12))
  const { defaultFgRgb, defaultBgRgb } = getAnsiThemeDefaults('dark')
  const bgRgb: AnsiRgbTuple = opts?.background ?? defaultBgRgb

  const lines = parseAnsiStyledLines(ansiText, { theme: 'dark' })
  const detectedMaxCols = lines.reduce(
    (max, line) =>
      Math.max(
        max,
        line.reduce((acc, s) => acc + Array.from(s.text).length, 0),
      ),
    1,
  )
  const columns = Math.max(1, Math.trunc(opts?.columns ?? detectedMaxCols))
  const rowCount = Math.max(1, lines.length)

  const imgWidth = columns * GLYPH_WIDTH + padding * 2
  const imgHeight = rowCount * GLYPH_HEIGHT + padding * 2
  const rgba = new Uint8Array(imgWidth * imgHeight * 4)

  // Fill canvas background
  for (let p = 0; p < imgWidth * imgHeight; p++) {
    const idx = p * 4
    rgba[idx] = bgRgb[0]
    rgba[idx + 1] = bgRgb[1]
    rgba[idx + 2] = bgRgb[2]
    rgba[idx + 3] = 255
  }

  const setPixel = (px: number, py: number, rgb: AnsiRgbTuple) => {
    if (px < 0 || py < 0 || px >= imgWidth || py >= imgHeight) return
    const idx = (py * imgWidth + px) * 4
    rgba[idx] = rgb[0]
    rgba[idx + 1] = rgb[1]
    rgba[idx + 2] = rgb[2]
    rgba[idx + 3] = 255
  }

  for (let rowIdx = 0; rowIdx < lines.length; rowIdx++) {
    const line = lines[rowIdx]!
    let col = 0
    for (const span of line) {
      if (!span.text) continue
      const cellBg = span.bgRgb ?? bgRgb
      let cellFg: AnsiRgbTuple = span.fgRgb ?? defaultFgRgb
      if (span.dim) {
        cellFg = [
          Math.round(cellFg[0] * 0.6 + cellBg[0] * 0.4),
          Math.round(cellFg[1] * 0.6 + cellBg[1] * 0.4),
          Math.round(cellFg[2] * 0.6 + cellBg[2] * 0.4),
        ]
      }

      for (const ch of Array.from(span.text)) {
        if (col >= columns) break
        const cellOriginX = padding + col * GLYPH_WIDTH
        const cellOriginY = padding + rowIdx * GLYPH_HEIGHT

        if (span.bgRgb) {
          for (let gy = 0; gy < GLYPH_HEIGHT; gy++) {
            for (let gx = 0; gx < GLYPH_WIDTH; gx++) {
              setPixel(cellOriginX + gx, cellOriginY + gy, cellBg)
            }
          }
        }

        const glyph = getGlyphBitmap(ch)
        for (let gy = 0; gy < GLYPH_HEIGHT; gy++) {
          let rowMask = glyph[gy]!
          if (span.bold) {
            rowMask = (rowMask | (rowMask >>> 1)) & 0xff
          }
          if (span.underline && gy === GLYPH_HEIGHT - 2) {
            rowMask = 0xff
          }
          if (rowMask === 0) continue

          for (let gx = 0; gx < GLYPH_WIDTH; gx++) {
            if ((rowMask & (0x80 >>> gx)) !== 0) {
              setPixel(cellOriginX + gx, cellOriginY + gy, cellFg)
            }
          }
        }

        col += 1
      }
      if (col >= columns) break
    }
  }

  return encodeRgbaToPng(imgWidth, imgHeight, rgba)
}
