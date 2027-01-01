export type RGBTuple = {
  r: number
  g: number
  b: number
}

export const ERROR_RED: RGBTuple = { r: 171, g: 43, b: 63 }

export function getDefaultCharacters(): string[] {
  if (process.env.TERM === 'xterm-ghostty') {
    return ['·', '✢', '✳', '✶', '✻', '*']
  }
  return process.platform === 'darwin'
    ? ['·', '✢', '✳', '✶', '✻', '✽']
    : ['·', '✢', '*', '✶', '✻', '✽']
}

export function interpolateColor(
  color1: RGBTuple,
  color2: RGBTuple,
  t: number,
): RGBTuple {
  const clamped = Math.max(0, Math.min(1, t))
  return {
    r: Math.round(color1.r + (color2.r - color1.r) * clamped),
    g: Math.round(color1.g + (color2.g - color1.g) * clamped),
    b: Math.round(color1.b + (color2.b - color1.b) * clamped),
  }
}

export function toRGBColor(color: RGBTuple): `rgb(${number},${number},${number})` {
  return `rgb(${color.r},${color.g},${color.b})`
}

const RGB_CACHE = new Map<string, RGBTuple | null>()

export function parseRGB(colorStr: string): RGBTuple | null {
  const cached = RGB_CACHE.get(colorStr)
  if (cached !== undefined) return cached

  const match = colorStr.match(/rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)/)
  const result = match
    ? {
        r: Number.parseInt(match[1]!, 10),
        g: Number.parseInt(match[2]!, 10),
        b: Number.parseInt(match[3]!, 10),
      }
    : null
  RGB_CACHE.set(colorStr, result)
  return result
}
