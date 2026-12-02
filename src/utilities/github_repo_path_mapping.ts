import { existsSync } from 'fs'
import { resolve } from 'path'
import { getGlobalConfig, saveGlobalConfig } from './config.js'

export function recordGitHubRepoPath(repoSlug: string, cwd: string): void {
  const normalizedSlug = repoSlug.trim().toLowerCase()
  if (!normalizedSlug || !normalizedSlug.includes('/')) return
  const normalizedPath = resolve(cwd)
  saveGlobalConfig(cfg => {
    const existing = (cfg.githubRepoPaths ?? {}) as Record<string, string[]>
    const list = existing[normalizedSlug] ?? []
    const deduped = [
      normalizedPath,
      ...list.filter(p => p !== normalizedPath),
    ].slice(0, 10)
    return {
      ...cfg,
      githubRepoPaths: {
        ...existing,
        [normalizedSlug]: deduped,
      },
    }
  })
}

export function resolveGitHubRepoLocalPath(repoSlug: string): string | null {
  const normalizedSlug = repoSlug.trim().toLowerCase()
  const cfg = getGlobalConfig()
  const map = (cfg.githubRepoPaths ?? {}) as Record<string, string[]>
  const candidates = map[normalizedSlug] ?? []
  for (const dir of candidates) {
    if (existsSync(dir)) {
      return dir
    }
  }
  return null
}
