import { closeSync, mkdirSync, openSync, readFileSync, rmSync, writeSync } from 'fs'
import { dirname, join } from 'path'
import { getClaudeConfigHomeDir } from '../env_utils.js'
import { safeParseJson } from '../json.js'

export type ComputerUseLockInfo = {
  pid: number
  sessionId: string
  acquiredAt: number
}

function defaultPidAlive(pid: number): boolean {
  if (pid <= 1) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

export function getDefaultComputerUseLockPath(): string {
  return join(getClaudeConfigHomeDir(), 'computer-use.lock')
}

export function readComputerUseLock(
  lockPath: string = getDefaultComputerUseLockPath(),
): ComputerUseLockInfo | null {
  try {
    const raw = readFileSync(lockPath, 'utf8')
    const parsed = safeParseJson(raw, false) as Partial<ComputerUseLockInfo> | null
    if (
      !parsed ||
      typeof parsed.pid !== 'number' ||
      typeof parsed.sessionId !== 'string' ||
      typeof parsed.acquiredAt !== 'number'
    ) {
      return null
    }
    return {
      pid: parsed.pid,
      sessionId: parsed.sessionId,
      acquiredAt: parsed.acquiredAt,
    }
  } catch {
    return null
  }
}

/**
 * Acquires an exclusive (`wx` / `O_EXCL`) system-wide Computer Use lock so
 * two CLI instances cannot simultaneously drive the mouse/keyboard.
 * Reclaims stale locks if the recorded holder PID is dead.
 */
export function acquireComputerUseLock(options?: {
  lockPath?: string
  pid?: number
  sessionId?: string
  isPidAlive?: (pid: number) => boolean
}):
  | { acquired: true; release: () => void; info: ComputerUseLockInfo }
  | { acquired: false; holder: ComputerUseLockInfo | null } {
  const lockPath = options?.lockPath ?? getDefaultComputerUseLockPath()
  const pid = options?.pid ?? process.pid
  const sessionId = options?.sessionId ?? 'default'
  const isPidAlive = options?.isPidAlive ?? defaultPidAlive

  const info: ComputerUseLockInfo = {
    pid,
    sessionId,
    acquiredAt: Date.now(),
  }

  mkdirSync(dirname(lockPath), { recursive: true })

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(lockPath, 'wx', 0o600)
      try {
        writeSync(fd, JSON.stringify(info, null, 2) + '\n', undefined, 'utf8')
      } finally {
        closeSync(fd)
      }
      return {
        acquired: true,
        info,
        release: () => {
          const cur = readComputerUseLock(lockPath)
          if (!cur || (cur.pid === info.pid && cur.sessionId === info.sessionId)) {
            try {
              rmSync(lockPath, { force: true })
            } catch {
              // Ignore
            }
          }
        },
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') {
        return { acquired: false, holder: null }
      }
      const existing = readComputerUseLock(lockPath)
      if (existing && isPidAlive(existing.pid)) {
        return { acquired: false, holder: existing }
      }
      try {
        rmSync(lockPath, { force: true })
      } catch {
        return { acquired: false, holder: existing }
      }
    }
  }

  return { acquired: false, holder: readComputerUseLock(lockPath) }
}
