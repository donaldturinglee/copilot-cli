import { execFileSync } from 'child_process'
import { mkdirSync, openSync, readFileSync, rmSync, writeSync, closeSync } from 'fs'
import { dirname } from 'path'
import { safeParseJson } from '../json.js'

export type VersionLockContent = {
  pid: number
  processName: string
  version: string
  execPath: string
  acquiredAt: number
}

const STALE_FALLBACK_MS = 2 * 60 * 60 * 1000

type ProcessInspector = {
  isAlive: (pid: number) => boolean
  getProcessCommand: (pid: number) => string | null
}

let inspectorOverride: ProcessInspector | null = null

export function setProcessInspectorForTesting(
  inspector: ProcessInspector | null,
): void {
  inspectorOverride = inspector
}

export function isProcessRunning(pid: number): boolean {
  if (pid <= 1) return false
  if (inspectorOverride) {
    return inspectorOverride.isAlive(pid)
  }
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

export function queryProcessCommandName(pid: number): string | null {
  if (inspectorOverride) {
    return inspectorOverride.getProcessCommand(pid)
  }
  try {
    if (process.platform === 'win32') {
      const out = execFileSync(
        'tasklist',
        ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'],
        { encoding: 'utf8', timeout: 2_000 },
      )
      const trimmed = out.trim()
      if (!trimmed || trimmed.startsWith('INFO:')) return null
      return trimmed
    }
    const out = execFileSync('ps', ['-p', String(pid), '-o', 'comm='], {
      encoding: 'utf8',
      timeout: 2_000,
    })
    return out.trim() || null
  } catch {
    return null
  }
}

/**
 * Mitigates PID reuse by verifying both that the PID is alive AND that its OS
 * process name still matches the expected CLI/runtime binary (`claude`,
 * `copilot`, `bun`, `node`, or `expectedProcessName`).
 */
export function isMatchingOwnerProcess(
  lock: VersionLockContent,
  nowMs: number = Date.now(),
): boolean {
  if (!isProcessRunning(lock.pid)) {
    return false
  }
  if (lock.pid === process.pid && !inspectorOverride) {
    return true
  }
  const cmd = queryProcessCommandName(lock.pid)
  if (!cmd) {
    return nowMs - lock.acquiredAt < STALE_FALLBACK_MS
  }
  const lowerCmd = cmd.toLowerCase()
  const lowerExpected = lock.processName.toLowerCase()
  return (
    lowerCmd.includes(lowerExpected) ||
    lowerCmd.includes('claude') ||
    lowerCmd.includes('copilot')
  )
}

export function readVersionLock(lockFilePath: string): VersionLockContent | null {
  try {
    const raw = readFileSync(lockFilePath, 'utf8')
    const parsed = safeParseJson(raw, false) as Partial<VersionLockContent> | null
    if (
      !parsed ||
      typeof parsed.pid !== 'number' ||
      typeof parsed.version !== 'string' ||
      typeof parsed.acquiredAt !== 'number'
    ) {
      return null
    }
    return {
      pid: parsed.pid,
      processName:
        typeof parsed.processName === 'string' ? parsed.processName : 'copilot',
      version: parsed.version,
      execPath: typeof parsed.execPath === 'string' ? parsed.execPath : '',
      acquiredAt: parsed.acquiredAt,
    }
  } catch {
    return null
  }
}

/**
 * Acquires an exclusive (`wx` / `O_EXCL`) anti-PID-reuse upgrade/version lock.
 * Automatically reclaims stale locks left behind by dead or PID-reused processes.
 */
export function acquirePidUpgradeLock(
  lockFilePath: string,
  options?: {
    pid?: number
    processName?: string
    version?: string
    execPath?: string
    nowMs?: number
  },
): { acquired: true; release: () => void } | { acquired: false; holder: VersionLockContent | null } {
  const nowMs = options?.nowMs ?? Date.now()
  const content: VersionLockContent = {
    pid: options?.pid ?? process.pid,
    processName: options?.processName ?? 'copilot',
    version: options?.version ?? '0.0.1',
    execPath: options?.execPath ?? process.execPath,
    acquiredAt: nowMs,
  }

  mkdirSync(dirname(lockFilePath), { recursive: true })

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(lockFilePath, 'wx', 0o600)
      try {
        writeSync(fd, JSON.stringify(content, null, 2) + '\n', undefined, 'utf8')
      } finally {
        closeSync(fd)
      }
      return {
        acquired: true,
        release: () => {
          const current = readVersionLock(lockFilePath)
          if (!current || current.pid === content.pid) {
            try {
              rmSync(lockFilePath, { force: true })
            } catch {
              // Ignore
            }
          }
        },
      }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code !== 'EEXIST') {
        return { acquired: false, holder: null }
      }
      const existing = readVersionLock(lockFilePath)
      if (existing && isMatchingOwnerProcess(existing, nowMs)) {
        return { acquired: false, holder: existing }
      }
      // Stale or PID-reused lock — reclaim and retry once
      try {
        rmSync(lockFilePath, { force: true })
      } catch {
        return { acquired: false, holder: existing }
      }
    }
  }

  return { acquired: false, holder: readVersionLock(lockFilePath) }
}
