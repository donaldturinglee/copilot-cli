import { type ChildProcess, spawn } from 'child_process'
import { registerCleanup } from '../utilities/cleanup_registry.js'

let activeInhibitor: ChildProcess | null = null
let refCount = 0
let spawnOverride: typeof spawn | null = null

export function setPreventSleepSpawnerForTesting(
  fn: typeof spawn | null,
): void {
  spawnOverride = fn
}

/**
 * Prevents idle OS sleep during long-running agent turns (`caffeinate -i` on
 * macOS, `systemd-inhibit` on Linux, reference-counted no-op fallback elsewhere).
 */
export function acquirePreventSleep(): () => void {
  refCount += 1
  if (refCount === 1 && !activeInhibitor) {
    const spawner = spawnOverride ?? spawn
    try {
      if (process.platform === 'darwin') {
        activeInhibitor = spawner('caffeinate', ['-i', '-w', String(process.pid)], {
          stdio: 'ignore',
          detached: true,
        })
        activeInhibitor.unref()
      } else if (process.platform === 'linux') {
        activeInhibitor = spawner(
          'systemd-inhibit',
          ['--what=idle', '--who=copilot-cli', '--why=Agent turn active', 'sleep', '3600'],
          { stdio: 'ignore', detached: true },
        )
        activeInhibitor.unref()
      }
    } catch {
      activeInhibitor = null
    }
    registerCleanup(async () => releaseAllPreventSleep())
  }

  let released = false
  return () => {
    if (released) return
    released = true
    refCount = Math.max(0, refCount - 1)
    if (refCount === 0) {
      releaseAllPreventSleep()
    }
  }
}

export function isPreventSleepActive(): boolean {
  return refCount > 0
}

export function releaseAllPreventSleep(): void {
  refCount = 0
  if (activeInhibitor) {
    try {
      activeInhibitor.kill('SIGTERM')
    } catch {
      // Ignore
    }
    activeInhibitor = null
  }
}
