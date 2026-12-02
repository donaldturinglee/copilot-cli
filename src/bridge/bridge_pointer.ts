import { createHash } from 'crypto'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import { getClaudeConfigHomeDir } from '../utilities/env_utils.js'

export type BridgePointerData = {
  environmentId: string
  sessionId?: string
  bridgeId: string
  dir: string
  pid: number
  updatedAt: number
}

const POINTER_TTL_MS = 4 * 60 * 60 * 1000

function getPointerPath(dir: string): string {
  const dirHash = createHash('sha256').update(dir).digest('hex').slice(0, 16)
  return join(getClaudeConfigHomeDir(), 'bridge', `pointer-${dirHash}.json`)
}

export function writeBridgePointer(
  dir: string,
  pointer: Omit<BridgePointerData, 'dir' | 'pid' | 'updatedAt'>,
): void {
  const filePath = getPointerPath(dir)
  const record: BridgePointerData = {
    ...pointer,
    dir,
    pid: process.pid,
    updatedAt: Date.now(),
  }
  try {
    mkdirSync(dirname(filePath), { recursive: true })
    writeFileSync(filePath, JSON.stringify(record, null, 2), 'utf8')
  } catch {
    // Non-fatal
  }
}

export function readBridgePointer(dir: string): BridgePointerData | null {
  const filePath = getPointerPath(dir)
  try {
    const raw = JSON.parse(
      readFileSync(filePath, 'utf8'),
    ) as Partial<BridgePointerData>
    if (
      !raw ||
      typeof raw.environmentId !== 'string' ||
      typeof raw.bridgeId !== 'string' ||
      typeof raw.updatedAt !== 'number'
    ) {
      return null
    }
    if (Date.now() - raw.updatedAt > POINTER_TTL_MS) {
      clearBridgePointer(dir)
      return null
    }
    return {
      environmentId: raw.environmentId,
      sessionId: raw.sessionId,
      bridgeId: raw.bridgeId,
      dir: raw.dir ?? dir,
      pid: raw.pid ?? 0,
      updatedAt: raw.updatedAt,
    }
  } catch {
    return null
  }
}

export function clearBridgePointer(dir: string): void {
  try {
    rmSync(getPointerPath(dir), { force: true })
  } catch {
    // Non-fatal
  }
}
