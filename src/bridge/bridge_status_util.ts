import { createHash } from 'crypto'
import {
  getClaudeAiBaseUrl,
  getRemoteSessionUrl,
} from '../constants/product.js'

export function buildBridgeConnectUrl(
  environmentId: string,
  ingressUrl?: string,
): string {
  const base = getClaudeAiBaseUrl(undefined, ingressUrl)
  return `${base}/code?bridge=${encodeURIComponent(environmentId)}`
}

export function buildBridgeSessionUrl(
  sessionId: string,
  ingressUrl?: string,
): string {
  return getRemoteSessionUrl(sessionId, ingressUrl)
}

/**
 * Generates a compact Unicode half-block matrix representation of a URL for
 * terminal QR-style display without requiring external native QR dependencies.
 */
export function renderTerminalQrBlock(url: string, size = 21): string {
  const gridSize = Math.max(15, size | 1)
  const matrix: boolean[][] = Array.from({ length: gridSize }, () =>
    Array<boolean>(gridSize).fill(false),
  )

  const stampFinder = (ox: number, oy: number): void => {
    for (let dy = 0; dy < 7; dy++) {
      for (let dx = 0; dx < 7; dx++) {
        const border = dx === 0 || dx === 6 || dy === 0 || dy === 6
        const center = dx >= 2 && dx <= 4 && dy >= 2 && dy <= 4
        matrix[oy + dy]![ox + dx] = border || center
      }
    }
  }

  stampFinder(0, 0)
  stampFinder(gridSize - 7, 0)
  stampFinder(0, gridSize - 7)

  const digest = createHash('sha256').update(url).digest()
  let bitIdx = 0
  for (let y = 0; y < gridSize; y++) {
    for (let x = 0; x < gridSize; x++) {
      const inFinder =
        (x < 8 && y < 8) ||
        (x >= gridSize - 8 && y < 8) ||
        (x < 8 && y >= gridSize - 8)
      if (inFinder) continue
      const byte = digest[Math.floor(bitIdx / 8) % digest.length] ?? 0
      matrix[y]![x] = ((byte >> (bitIdx % 8)) & 1) === 1
      bitIdx += 1
    }
  }

  const lines: string[] = []
  for (let y = 0; y < gridSize; y += 2) {
    let row = '  '
    for (let x = 0; x < gridSize; x++) {
      const top = matrix[y]?.[x] ?? false
      const bottom = matrix[y + 1]?.[x] ?? false
      if (top && bottom) row += '█'
      else if (top) row += '▀'
      else if (bottom) row += '▄'
      else row += ' '
    }
    lines.push(row)
  }
  return lines.join('\n')
}

export function formatBridgeStatusSummary(args: {
  connected: boolean
  sessionActive: boolean
  reconnecting: boolean
  sessionUrl?: string
  connectUrl?: string
  environmentId?: string
  error?: string
}): string {
  if (args.error) {
    return `Remote Control error: ${args.error}`
  }
  if (args.reconnecting) {
    return 'Remote Control reconnecting…'
  }
  if (args.sessionActive && args.sessionUrl) {
    return `Remote Control active: ${args.sessionUrl}`
  }
  if (args.connected && args.connectUrl) {
    return `Remote Control ready: ${args.connectUrl}`
  }
  return 'Remote Control disconnected'
}
