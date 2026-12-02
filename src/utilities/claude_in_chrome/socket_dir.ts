import { chmodSync, mkdirSync, readdirSync, rmSync, statSync } from 'fs'
import { tmpdir, userInfo } from 'os'
import { join } from 'path'

export type PidAliveChecker = (pid: number) => boolean

function defaultIsPidAlive(pid: number): boolean {
  if (pid <= 1) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

export function getDefaultChromeSocketDir(): string {
  const uidOrUser =
    typeof process.getuid === 'function'
      ? String(process.getuid())
      : userInfo().username.replace(/[^a-zA-Z0-9_-]/g, '_')
  return join(tmpdir(), `claude-mcp-browser-bridge-${uidOrUser}`)
}

/**
 * Ensures the browser bridge socket directory exists with strict `0o700`
 * owner-only permissions.
 */
export function ensureChromeSocketDirectory(
  socketDir: string = getDefaultChromeSocketDir(),
): { path: string; mode: number } {
  mkdirSync(socketDir, { recursive: true, mode: 0o700 })
  if (process.platform !== 'win32') {
    chmodSync(socketDir, 0o700)
  }
  const st = statSync(socketDir)
  return {
    path: socketDir,
    mode: process.platform === 'win32' ? 0o700 : st.mode & 0o777,
  }
}

export function getSocketFilePathForPid(
  socketDir: string,
  pid: number = process.pid,
): string {
  return join(socketDir, `${pid}.sock`)
}

/**
 * Scans `<pid>.sock` entries in `socketDir` and reaps stale socket files whose
 * owning PID is no longer alive.
 */
export function reapDeadPidSockets(
  socketDir: string,
  isPidAlive: PidAliveChecker = defaultIsPidAlive,
): number[] {
  let entries: string[]
  try {
    entries = readdirSync(socketDir)
  } catch {
    return []
  }

  const reaped: number[] = []
  for (const name of entries) {
    const match = /^(\d+)\.sock$/.exec(name)
    if (!match?.[1]) continue
    const pid = Number.parseInt(match[1], 10)
    if (!Number.isSafeInteger(pid)) continue
    if (!isPidAlive(pid)) {
      try {
        rmSync(join(socketDir, name), { force: true })
        reaped.push(pid)
      } catch {
        // Ignore race
      }
    }
  }
  return reaped
}
