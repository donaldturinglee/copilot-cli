import { readdir, rm, stat } from 'fs/promises'
import { join } from 'path'
import { getClaudeConfigHomeDir } from './env_utils.js'

const DEFAULT_LOG_RETENTION_MS = 14 * 24 * 60 * 60 * 1000

export async function pruneStaleDirectoryFiles(
  dirPath: string,
  maxAgeMs: number = DEFAULT_LOG_RETENTION_MS,
  nowMs: number = Date.now(),
): Promise<number> {
  let removed = 0
  let entries: string[]
  try {
    entries = await readdir(dirPath)
  } catch {
    return 0
  }

  for (const name of entries) {
    const full = join(dirPath, name)
    try {
      const st = await stat(full)
      if (st.isFile() && nowMs - st.mtimeMs > maxAgeMs) {
        await rm(full, { force: true })
        removed += 1
      }
    } catch {
      // Skip concurrent deletions
    }
  }
  return removed
}

export async function runBackgroundHousekeeping(): Promise<number> {
  const logsDir = join(getClaudeConfigHomeDir(), 'logs')
  return pruneStaleDirectoryFiles(logsDir)
}
