import { execFileSync } from 'child_process'

export interface IdePathConverter {
  toLocalPath(idePath: string): string
  toIdePath(localPath: string): string
}

export class WindowsToWslConverter implements IdePathConverter {
  constructor(private readonly wslDistroName?: string) {}

  toLocalPath(windowsPath: string): string {
    if (!windowsPath) return windowsPath
    if (this.wslDistroName && !checkWslDistroMatch(windowsPath, this.wslDistroName)) {
      return windowsPath
    }
    if (process.platform === 'linux') {
      try {
        return execFileSync('wslpath', ['-u', windowsPath], {
          encoding: 'utf8',
          stdio: ['pipe', 'pipe', 'ignore'],
        }).trim()
      } catch {
        // Fallback below
      }
    }
    return windowsPath
      .replace(/\\/g, '/')
      .replace(/^([A-Za-z]):/, (_, letter: string) => `/mnt/${letter.toLowerCase()}`)
  }

  toIdePath(wslPath: string): string {
    if (!wslPath) return wslPath
    const mntMatch = /^\/mnt\/([a-zA-Z])(\/.*)?$/.exec(wslPath)
    if (mntMatch?.[1]) {
      const rest = (mntMatch[2] ?? '').replace(/\//g, '\\')
      return `${mntMatch[1].toUpperCase()}:${rest || '\\'}`
    }
    return wslPath
  }
}

export function checkWslDistroMatch(
  windowsPath: string,
  wslDistroName: string,
): boolean {
  const uncMatch = /^\\\\wsl(?:\.localhost|\$)\\([^\\]+)(.*)$/.exec(windowsPath)
  if (uncMatch) {
    return uncMatch[1] === wslDistroName
  }
  return true
}
