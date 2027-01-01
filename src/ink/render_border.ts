import cliBoxes, { type Boxes } from 'cli-boxes'
import type { ThemeName } from '../utilities/theme.js'
import { colorize } from './colorize.js'
import type { DOMElement } from './dom.js'
import type { Rectangle } from './layout/geometry.js'
import type { Output } from './output.js'
import { stringWidth } from './string_width.js'
import { SGR_DIM, SGR_NO_BOLD_OR_DIM } from './termio/sgr.js'

export const CUSTOM_BORDER_STYLES = {
  dashed: {
    top: '╌',
    left: '╎',
    right: '╎',
    bottom: '╌',
    topLeft: ' ',
    topRight: ' ',
    bottomLeft: ' ',
    bottomRight: ' ',
  },
} as const

function applyStyle(
  text: string,
  color: string | undefined,
  dim: boolean | undefined,
  themeName: ThemeName,
): string {
  if (!text) return ''
  let out = color ? colorize(text, color, 'foreground', themeName) : text
  if (dim) {
    out = `${SGR_DIM}${out}${SGR_NO_BOLD_OR_DIM}`
  }
  return out
}

function embedTextInBorder(
  borderLine: string,
  text: string,
  align: 'start' | 'end' | 'center',
  offset = 0,
  borderChar: string,
): [before: string, text: string, after: string] {
  const textLength = stringWidth(text)
  const borderLength = borderLine.length

  if (textLength >= borderLength - 2) {
    return ['', text.slice(0, Math.max(0, borderLength)), '']
  }

  let position: number
  if (align === 'center') {
    position = Math.floor((borderLength - textLength) / 2)
  } else if (align === 'start') {
    position = offset + 1
  } else {
    position = borderLength - textLength - offset - 1
  }

  position = Math.max(1, Math.min(position, borderLength - textLength - 1))

  const before = borderLine.slice(0, 1) + borderChar.repeat(position - 1)
  const after =
    borderChar.repeat(Math.max(0, borderLength - position - textLength - 1)) +
    borderLine.slice(borderLength - 1)

  return [before, text, after]
}

export function renderBorder(
  x: number,
  y: number,
  node: DOMElement,
  output: Output,
  themeName: ThemeName,
  clip?: Rectangle,
  noSelect?: boolean,
): void {
  const { style } = node
  if (!style.borderStyle || !node.layoutNode) return

  const width = node.layoutNode.getComputedWidth()
  const height = node.layoutNode.getComputedHeight()
  if (width <= 0 || height <= 0) return

  const box =
    typeof style.borderStyle === 'string'
      ? (CUSTOM_BORDER_STYLES[
          style.borderStyle as keyof typeof CUSTOM_BORDER_STYLES
        ] ?? cliBoxes[style.borderStyle as keyof Boxes])
      : style.borderStyle

  const showTop = style.borderTop !== false
  const showBottom = style.borderBottom !== false
  const showLeft = style.borderLeft !== false
  const showRight = style.borderRight !== false

  const topColor = style.borderTopColor ?? style.borderColor
  const bottomColor = style.borderBottomColor ?? style.borderColor
  const leftColor = style.borderLeftColor ?? style.borderColor
  const rightColor = style.borderRightColor ?? style.borderColor

  const topDim = style.borderTopDimColor ?? style.borderDimColor
  const bottomDim = style.borderBottomDimColor ?? style.borderDimColor
  const leftDim = style.borderLeftDimColor ?? style.borderDimColor
  const rightDim = style.borderRightDimColor ?? style.borderDimColor

  const innerW = Math.max(0, width - (showLeft ? 1 : 0) - (showRight ? 1 : 0))
  const innerH = Math.max(0, height - (showTop ? 1 : 0) - (showBottom ? 1 : 0))

  if (showTop) {
    const topLine =
      (showLeft ? box.topLeft : '') +
      box.top.repeat(innerW) +
      (showRight ? box.topRight : '')
    let styledTop: string
    if (style.borderText?.position === 'top') {
      const [before, text, after] = embedTextInBorder(
        topLine,
        style.borderText.content,
        style.borderText.align,
        style.borderText.offset ?? 0,
        box.top,
      )
      styledTop =
        applyStyle(before, topColor, topDim, themeName) +
        text +
        applyStyle(after, topColor, topDim, themeName)
    } else {
      styledTop = applyStyle(topLine, topColor, topDim, themeName)
    }
    output.write(x, y, styledTop, {
      clip,
      noSelect,
    })
  }

  if (showLeft && innerH > 0) {
    const leftChar = applyStyle(box.left, leftColor, leftDim, themeName)
    const startY = y + (showTop ? 1 : 0)
    for (let row = 0; row < innerH; row++) {
      output.write(x, startY + row, leftChar, { clip, noSelect })
    }
  }

  if (showRight && innerH > 0) {
    const rightChar = applyStyle(box.right, rightColor, rightDim, themeName)
    const startY = y + (showTop ? 1 : 0)
    const rightX = x + width - 1
    for (let row = 0; row < innerH; row++) {
      output.write(rightX, startY + row, rightChar, { clip, noSelect })
    }
  }

  if (showBottom && height > (showTop ? 1 : 0)) {
    const bottomLine =
      (showLeft ? box.bottomLeft : '') +
      box.bottom.repeat(innerW) +
      (showRight ? box.bottomRight : '')
    let styledBottom: string
    if (style.borderText?.position === 'bottom') {
      const [before, text, after] = embedTextInBorder(
        bottomLine,
        style.borderText.content,
        style.borderText.align,
        style.borderText.offset ?? 0,
        box.bottom,
      )
      styledBottom =
        applyStyle(before, bottomColor, bottomDim, themeName) +
        text +
        applyStyle(after, bottomColor, bottomDim, themeName)
    } else {
      styledBottom = applyStyle(bottomLine, bottomColor, bottomDim, themeName)
    }
    output.write(x, y + height - 1, styledBottom, { clip, noSelect })
  }
}
