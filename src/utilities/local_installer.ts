import { homedir } from 'os'
import { join } from 'path'
import { existsSync } from 'fs'

export function getLocalNpmInstallPrefix(): string {
  return join(homedir(), '.copilot', 'local')
}

export function hasLocalInstallerInstallation(): boolean {
  return existsSync(join(getLocalNpmInstallPrefix(), 'package.json'))
}
