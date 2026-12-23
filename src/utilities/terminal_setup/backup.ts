/**
 * Terminal configuration backup and restoration utilities covering
 * VS Code, Cursor, Windsurf, Kitty, WezTerm, Windows Terminal, iTerm2,
 * and Apple Terminal profiles.
 */

import { createHash } from 'crypto'
import { copyFile, mkdir, readdir, stat } from 'fs/promises'
import { homedir } from 'os'
import { basename, dirname, join, resolve } from 'path'

export type SupportedTerminalConfigTarget =
  | 'vscode'
  | 'cursor'
  | 'windsurf'
  | 'kitty'
  | 'wezterm'
  | 'windows-terminal'
  | 'iterm2'
  | 'apple-terminal'

let backupSequenceCounter = 0

function computePathFingerprint(filePath: string): string {
  return createHash('sha256')
    .update(resolve(filePath))
    .digest('hex')
    .slice(0, 8)
}

function nextBackupTimestampToken(): string {
  backupSequenceCounter += 1
  const millis = String(Date.now()).padStart(13, '0')
  const seq = String(backupSequenceCounter).padStart(6, '0')
  return `${millis}-${seq}`
}

export function getDefaultTerminalConfigPath(
  terminal: SupportedTerminalConfigTarget,
  opts?: {
    platform?: NodeJS.Platform
    homeDir?: string
    env?: NodeJS.ProcessEnv
  },
): string {
  const plat = opts?.platform ?? process.platform
  const home = opts?.homeDir ?? homedir()
  const env = opts?.env ?? process.env
  const xdgConfig = env.XDG_CONFIG_HOME || join(home, '.config')

  switch (terminal) {
    case 'vscode':
    case 'cursor':
    case 'windsurf': {
      const editorDir =
        terminal === 'vscode'
          ? 'Code'
          : terminal === 'cursor'
            ? 'Cursor'
            : 'Windsurf'
      if (plat === 'win32') {
        const appData = env.APPDATA || join(home, 'AppData', 'Roaming')
        return join(appData, editorDir, 'User', 'keybindings.json')
      }
      if (plat === 'darwin') {
        return join(
          home,
          'Library',
          'Application Support',
          editorDir,
          'User',
          'keybindings.json',
        )
      }
      return join(xdgConfig, editorDir, 'User', 'keybindings.json')
    }

    case 'kitty': {
      if (plat === 'win32' && env.APPDATA) {
        return join(env.APPDATA, 'kitty', 'kitty.conf')
      }
      return join(xdgConfig, 'kitty', 'kitty.conf')
    }

    case 'wezterm': {
      return join(xdgConfig, 'wezterm', 'wezterm.lua')
    }

    case 'windows-terminal': {
      const localAppData =
        env.LOCALAPPDATA || join(home, 'AppData', 'Local')
      return join(
        localAppData,
        'Packages',
        'Microsoft.WindowsTerminal_8wekyb3d8bbwe',
        'LocalState',
        'settings.json',
      )
    }

    case 'iterm2': {
      if (plat === 'darwin') {
        return join(
          home,
          'Library',
          'Application Support',
          'iTerm2',
          'DynamicProfiles',
          'copilot-cli.json',
        )
      }
      return join(xdgConfig, 'iterm2', 'DynamicProfiles', 'copilot-cli.json')
    }

    case 'apple-terminal': {
      return join(home, 'Library', 'Preferences', 'com.apple.Terminal.plist')
    }
  }
}

/**
 * Creates a timestamped backup copy of `filePath` if the file exists.
 * Returns the created backup file path, or `null` when `filePath` does not exist.
 */
export async function backupConfigFile(
  filePath: string,
  backupDir?: string,
): Promise<string | null> {
  const resolvedSource = resolve(filePath)
  try {
    const info = await stat(resolvedSource)
    if (!info.isFile()) {
      return null
    }
  } catch {
    return null
  }

  const base = basename(resolvedSource)
  const fingerprint = computePathFingerprint(resolvedSource)
  const token = nextBackupTimestampToken()

  const targetDir = backupDir ? resolve(backupDir) : dirname(resolvedSource)
  await mkdir(targetDir, { recursive: true })

  const backupFileName = `${base}.${fingerprint}.${token}.bak`
  const backupPath = join(targetDir, backupFileName)
  await copyFile(resolvedSource, backupPath)
  return backupPath
}

/**
 * Restores the most recently created backup of `filePath` from `backupDir`
 * (or from `dirname(filePath)` when `backupDir` is omitted).
 */
export async function restoreLatestBackup(
  filePath: string,
  backupDir?: string,
): Promise<boolean> {
  const resolvedTarget = resolve(filePath)
  const searchDir = backupDir ? resolve(backupDir) : dirname(resolvedTarget)

  let entries: string[]
  try {
    entries = await readdir(searchDir)
  } catch {
    return false
  }

  const base = basename(resolvedTarget)
  const fingerprint = computePathFingerprint(resolvedTarget)
  const exactPrefix = `${base}.${fingerprint}.`
  const legacyPrefix = `${base}.`

  let matching = entries.filter(
    name => name.startsWith(exactPrefix) && name.endsWith('.bak'),
  )

  if (matching.length === 0 && !backupDir) {
    matching = entries.filter(
      name =>
        (name.startsWith(legacyPrefix) && name.endsWith('.bak')) ||
        name === `${base}.bak`,
    )
  }

  if (matching.length === 0) {
    return false
  }

  const withStats = await Promise.all(
    matching.map(async name => {
      const fullPath = join(searchDir, name)
      let mtimeMs = 0
      try {
        const info = await stat(fullPath)
        mtimeMs = info.mtimeMs
      } catch {
        mtimeMs = 0
      }
      return { name, fullPath, mtimeMs }
    }),
  )

  withStats.sort((a, b) => {
    const nameOrder = a.name.localeCompare(b.name)
    if (nameOrder !== 0) {
      return nameOrder
    }
    return a.mtimeMs - b.mtimeMs
  })

  const latest = withStats[withStats.length - 1]
  if (!latest) {
    return false
  }

  await mkdir(dirname(resolvedTarget), { recursive: true })
  await copyFile(latest.fullPath, resolvedTarget)
  return true
}
