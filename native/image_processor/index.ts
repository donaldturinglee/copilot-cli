/**
 * Native / pure-TS hybrid image processor bridge.
 * Parses PNG, JPEG, GIF, and WebP header dimensions in pure TypeScript, passes
 * through images already within `maxWidth`/`maxHeight`, and resizes oversized
 * images via a pure-TS PNG nearest-neighbor scaler or OS native image tools.
 */

import { type ChildProcess, spawn } from 'child_process'
import { mkdtemp, readFile, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { deflateSync, inflateSync } from 'zlib'

export type SupportedParsedImageFormat = 'png' | 'jpeg' | 'webp' | 'gif'

export interface NativeResizeResult {
  buffer: Buffer
  width: number
  height: number
  format: SupportedParsedImageFormat
}

export interface NativeImageProcessor {
  resize(
    input: Buffer,
    options: { maxWidth: number; maxHeight: number; quality?: number },
  ): Promise<NativeResizeResult> | NativeResizeResult
}

const PNG_SIGNATURE = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
])

export function parseImageDimensions(
  buf: Buffer,
): { width: number; height: number; format: SupportedParsedImageFormat } | null {
  if (buf.byteLength < 6) return null

  // 1. PNG: 8-byte signature + IHDR chunk (width @ 16, height @ 20)
  if (
    buf.byteLength >= 24 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a &&
    buf.toString('ascii', 12, 16) === 'IHDR'
  ) {
    const width = buf.readUInt32BE(16)
    const height = buf.readUInt32BE(20)
    if (width > 0 && height > 0) {
      return { width, height, format: 'png' }
    }
    return null
  }

  // 2. GIF: GIF87a or GIF89a (width @ 6 LE, height @ 8 LE)
  if (
    buf.byteLength >= 10 &&
    buf[0] === 0x47 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x38 &&
    (buf[4] === 0x37 || buf[4] === 0x39) &&
    buf[5] === 0x61
  ) {
    const width = buf.readUInt16LE(6)
    const height = buf.readUInt16LE(8)
    if (width > 0 && height > 0) {
      return { width, height, format: 'gif' }
    }
    return null
  }

  // 3. JPEG: FF D8 FF ... SOFn markers (0xC0..0xCF except 0xC4, 0xC8, 0xCC)
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    let offset = 2
    while (offset + 3 < buf.length) {
      if (buf[offset] !== 0xff) {
        offset += 1
        continue
      }
      while (offset < buf.length && buf[offset] === 0xff) {
        offset += 1
      }
      if (offset >= buf.length) break
      const marker = buf[offset]!
      offset += 1

      if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) {
        continue
      }
      if (offset + 2 > buf.length) break
      const segLen = buf.readUInt16BE(offset)
      if (segLen < 2) break

      const isSof =
        marker >= 0xc0 &&
        marker <= 0xcf &&
        marker !== 0xc4 &&
        marker !== 0xc8 &&
        marker !== 0xcc
      if (isSof) {
        if (offset + 7 <= buf.length) {
          const height = buf.readUInt16BE(offset + 3)
          const width = buf.readUInt16BE(offset + 5)
          if (width > 0 && height > 0) {
            return { width, height, format: 'jpeg' }
          }
        }
        return null
      }
      offset += segLen
    }
    return null
  }

  // 4. WebP: RIFF....WEBP (VP8 / VP8L / VP8X)
  if (
    buf.byteLength >= 25 &&
    buf.toString('ascii', 0, 4) === 'RIFF' &&
    buf.toString('ascii', 8, 12) === 'WEBP'
  ) {
    const chunkType = buf.toString('ascii', 12, 16)
    if (chunkType === 'VP8X' && buf.byteLength >= 30) {
      const width = 1 + buf.readUIntLE(24, 3)
      const height = 1 + buf.readUIntLE(27, 3)
      if (width > 0 && height > 0) {
        return { width, height, format: 'webp' }
      }
    } else if (chunkType === 'VP8 ' && buf.byteLength >= 30) {
      const width = buf.readUInt16LE(26) & 0x3fff
      const height = buf.readUInt16LE(28) & 0x3fff
      if (width > 0 && height > 0) {
        return { width, height, format: 'webp' }
      }
    } else if (chunkType === 'VP8L' && buf.byteLength >= 25) {
      const bits = buf.readUInt32LE(21)
      const width = (bits & 0x3fff) + 1
      const height = ((bits >>> 14) & 0x3fff) + 1
      if (width > 0 && height > 0) {
        return { width, height, format: 'webp' }
      }
    }
  }

  return null
}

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

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

function buildPngChunk(type: string, data: Buffer): Buffer {
  const out = Buffer.alloc(12 + data.byteLength)
  out.writeUInt32BE(data.byteLength, 0)
  out.write(type, 4, 4, 'ascii')
  if (data.byteLength > 0) {
    data.copy(out, 8)
  }
  const crc = crc32(out.subarray(4, 8 + data.byteLength))
  out.writeUInt32BE(crc, 8 + data.byteLength)
  return out
}

function encodeRawRgbaToPng(
  width: number,
  height: number,
  rgba: Uint8Array,
): Buffer {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // RGBA
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0

  const rowBytes = width * 4
  const scanlines = Buffer.alloc(height * (1 + rowBytes))
  for (let y = 0; y < height; y++) {
    const dstRowStart = y * (1 + rowBytes)
    scanlines[dstRowStart] = 0 // Filter 0: None
    const srcStart = y * rowBytes
    scanlines.set(rgba.subarray(srcStart, srcStart + rowBytes), dstRowStart + 1)
  }

  const compressed = deflateSync(scanlines, { level: 6 })
  return Buffer.concat([
    PNG_SIGNATURE,
    buildPngChunk('IHDR', ihdr),
    buildPngChunk('IDAT', compressed),
    buildPngChunk('IEND', Buffer.alloc(0)),
  ])
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  if (pb <= pc) return b
  return c
}

function tryPureTsPngResize(
  buf: Buffer,
  targetWidth: number,
  targetHeight: number,
): Buffer | null {
  try {
    let offset = 8
    let width = 0
    let height = 0
    let bitDepth = 0
    let colorType = 0
    let interlace = 0
    const idatChunks: Buffer[] = []

    while (offset + 8 <= buf.byteLength) {
      const length = buf.readUInt32BE(offset)
      const type = buf.toString('ascii', offset + 4, offset + 8)
      const dataStart = offset + 8
      const dataEnd = dataStart + length
      if (dataEnd + 4 > buf.byteLength) break

      if (type === 'IHDR' && length >= 13) {
        width = buf.readUInt32BE(dataStart)
        height = buf.readUInt32BE(dataStart + 4)
        bitDepth = buf[dataStart + 8]!
        colorType = buf[dataStart + 9]!
        interlace = buf[dataStart + 12]!
      } else if (type === 'IDAT') {
        idatChunks.push(buf.subarray(dataStart, dataEnd))
      } else if (type === 'IEND') {
        break
      }
      offset = dataEnd + 4
    }

    if (
      width <= 0 ||
      height <= 0 ||
      bitDepth !== 8 ||
      interlace !== 0 ||
      idatChunks.length === 0
    ) {
      return null
    }

    const channels =
      colorType === 6
        ? 4
        : colorType === 2
          ? 3
          : colorType === 4
            ? 2
            : colorType === 0
              ? 1
              : 0
    if (channels === 0) return null

    const stride = width * channels
    const inflated = inflateSync(Buffer.concat(idatChunks))
    if (inflated.byteLength < height * (1 + stride)) {
      return null
    }

    const rawPixels = new Uint8Array(height * stride)
    for (let y = 0; y < height; y++) {
      const filterType = inflated[y * (1 + stride)]!
      const srcOffset = y * (1 + stride) + 1
      const dstOffset = y * stride
      const prevOffset = (y - 1) * stride

      for (let i = 0; i < stride; i++) {
        const raw = inflated[srcOffset + i]!
        const left = i >= channels ? rawPixels[dstOffset + i - channels]! : 0
        const up = y > 0 ? rawPixels[prevOffset + i]! : 0
        const upLeft =
          y > 0 && i >= channels ? rawPixels[prevOffset + i - channels]! : 0

        let val = raw
        if (filterType === 1) {
          val = (raw + left) & 0xff
        } else if (filterType === 2) {
          val = (raw + up) & 0xff
        } else if (filterType === 3) {
          val = (raw + ((left + up) >> 1)) & 0xff
        } else if (filterType === 4) {
          val = (raw + paethPredictor(left, up, upLeft)) & 0xff
        }
        rawPixels[dstOffset + i] = val
      }
    }

    const srcRgba = new Uint8Array(width * height * 4)
    for (let p = 0; p < width * height; p++) {
      const s = p * channels
      const d = p * 4
      if (channels === 4) {
        srcRgba[d] = rawPixels[s]!
        srcRgba[d + 1] = rawPixels[s + 1]!
        srcRgba[d + 2] = rawPixels[s + 2]!
        srcRgba[d + 3] = rawPixels[s + 3]!
      } else if (channels === 3) {
        srcRgba[d] = rawPixels[s]!
        srcRgba[d + 1] = rawPixels[s + 1]!
        srcRgba[d + 2] = rawPixels[s + 2]!
        srcRgba[d + 3] = 255
      } else if (channels === 2) {
        const g = rawPixels[s]!
        srcRgba[d] = g
        srcRgba[d + 1] = g
        srcRgba[d + 2] = g
        srcRgba[d + 3] = rawPixels[s + 1]!
      } else {
        const g = rawPixels[s]!
        srcRgba[d] = g
        srcRgba[d + 1] = g
        srcRgba[d + 2] = g
        srcRgba[d + 3] = 255
      }
    }

    const dstRgba = new Uint8Array(targetWidth * targetHeight * 4)
    for (let ty = 0; ty < targetHeight; ty++) {
      const sy = Math.min(height - 1, Math.floor((ty * height) / targetHeight))
      for (let tx = 0; tx < targetWidth; tx++) {
        const sx = Math.min(width - 1, Math.floor((tx * width) / targetWidth))
        const srcIdx = (sy * width + sx) * 4
        const dstIdx = (ty * targetWidth + tx) * 4
        dstRgba[dstIdx] = srcRgba[srcIdx]!
        dstRgba[dstIdx + 1] = srcRgba[srcIdx + 1]!
        dstRgba[dstIdx + 2] = srcRgba[srcIdx + 2]!
        dstRgba[dstIdx + 3] = srcRgba[srcIdx + 3]!
      }
    }

    return encodeRawRgbaToPng(targetWidth, targetHeight, dstRgba)
  } catch {
    return null
  }
}

function runResizeCommand(
  cmd: string,
  args: readonly string[],
  timeoutMs = 8_000,
): Promise<boolean> {
  return new Promise<boolean>(resolve => {
    let settled = false
    let child: ChildProcess
    try {
      child = spawn(cmd, [...args], {
        stdio: 'ignore',
        windowsHide: true,
      })
    } catch {
      resolve(false)
      return
    }
    const finish = (ok: boolean) => {
      if (!settled) {
        settled = true
        clearTimeout(timer)
        resolve(ok)
      }
    }
    const timer = setTimeout(() => {
      try {
        child.kill()
      } catch {
        // Ignore
      }
      finish(false)
    }, timeoutMs)
    child.on('error', () => finish(false))
    child.on('close', code => finish(code === 0))
  })
}

async function tryOsImageResize(
  input: Buffer,
  format: SupportedParsedImageFormat,
  targetWidth: number,
  targetHeight: number,
): Promise<NativeResizeResult | null> {
  const workDir = await mkdtemp(join(tmpdir(), 'copilot-imgproc-'))
  const inFile = join(workDir, `input.${format}`)
  const outFile = join(workDir, 'output.png')

  try {
    await writeFile(inFile, input)

    let ok = false
    if (process.platform === 'darwin') {
      ok = await runResizeCommand('sips', [
        '-s',
        'format',
        'png',
        '-z',
        String(targetHeight),
        String(targetWidth),
        inFile,
        '--out',
        outFile,
      ])
    } else if (process.platform === 'win32') {
      const escapedIn = inFile.replace(/'/g, "''")
      const escapedOut = outFile.replace(/'/g, "''")
      const ps =
        `Add-Type -AssemblyName System.Drawing; ` +
        `$src = [System.Drawing.Image]::FromFile('${escapedIn}'); ` +
        `$bmp = New-Object System.Drawing.Bitmap(${targetWidth}, ${targetHeight}); ` +
        `$g = [System.Drawing.Graphics]::FromImage($bmp); ` +
        `$g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic; ` +
        `$g.DrawImage($src, 0, 0, ${targetWidth}, ${targetHeight}); ` +
        `$bmp.Save('${escapedOut}', [System.Drawing.Imaging.ImageFormat]::Png); ` +
        `$g.Dispose(); $bmp.Dispose(); $src.Dispose()`
      ok = await runResizeCommand('powershell', [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        ps,
      ])
    } else {
      ok = await runResizeCommand('ffmpeg', [
        '-y',
        '-loglevel',
        'error',
        '-i',
        inFile,
        '-vf',
        `scale=${targetWidth}:${targetHeight}`,
        outFile,
      ])
      if (!ok) {
        ok = await runResizeCommand('convert', [
          inFile,
          '-resize',
          `${targetWidth}x${targetHeight}!`,
          outFile,
        ])
      }
    }

    if (!ok) return null
    const resizedBuf = await readFile(outFile)
    const parsed = parseImageDimensions(resizedBuf)
    if (!parsed) return null
    return {
      buffer: resizedBuf,
      width: parsed.width,
      height: parsed.height,
      format: parsed.format,
    }
  } catch {
    return null
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {})
  }
}

const builtinImageProcessor: NativeImageProcessor = {
  async resize(
    input: Buffer,
    options: { maxWidth: number; maxHeight: number; quality?: number },
  ): Promise<NativeResizeResult> {
    const dims = parseImageDimensions(input)
    if (!dims) {
      return {
        buffer: input,
        width: 0,
        height: 0,
        format: 'png',
      }
    }

    const maxW = Math.max(1, Math.floor(options.maxWidth))
    const maxH = Math.max(1, Math.floor(options.maxHeight))

    if (dims.width <= maxW && dims.height <= maxH) {
      return {
        buffer: input,
        width: dims.width,
        height: dims.height,
        format: dims.format,
      }
    }

    const scale = Math.min(maxW / dims.width, maxH / dims.height)
    const targetWidth = Math.max(1, Math.round(dims.width * scale))
    const targetHeight = Math.max(1, Math.round(dims.height * scale))

    if (dims.format === 'png') {
      const pureResized = tryPureTsPngResize(input, targetWidth, targetHeight)
      if (pureResized) {
        return {
          buffer: pureResized,
          width: targetWidth,
          height: targetHeight,
          format: 'png',
        }
      }
    }

    const osResized = await tryOsImageResize(
      input,
      dims.format,
      targetWidth,
      targetHeight,
    )
    if (osResized) {
      return osResized
    }

    return {
      buffer: input,
      width: dims.width,
      height: dims.height,
      format: dims.format,
    }
  },
}

export function loadNativeImageProcessor(): NativeImageProcessor | null {
  return builtinImageProcessor
}
