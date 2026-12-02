import { homedir } from 'os'
import { join } from 'path'
import { existsSync } from 'fs'

export function getLocalNpmInstallPrefix(): string {
  return join(homedir(), '.claude', 'local')
}

export function hasLocalInstallerInstallation(): boolean {
  return existsSync(join(getLocalNpmInstallPrefix(), 'package.json'))
}
