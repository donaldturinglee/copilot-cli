/**
 * Setup and verification helpers for the `it2` iTerm2 Python CLI used by `ITermBackend`.
 */

import { getGlobalConfig, saveGlobalConfig } from '../../config.js'
import { logForDebugging } from '../../debug.js'
import {
  getSwarmCommandRunner,
  IT2_COMMAND,
  isIt2CliAvailable,
  resetDetectionCache,
} from './detection.js'

export { isIt2CliAvailable }

export type PythonPackageManager = 'uvx' | 'pipx' | 'pip' | 'pip3' | null

export type It2InstallResult = {
  success: boolean
  packageManager?: Exclude<PythonPackageManager, null>
  error?: string
}

export type It2VerifyResult = {
  success: boolean
  reason?: 'not_installed' | 'api_disabled' | 'not_running' | 'unknown'
  error?: string
}

export async function detectPythonPackageManager(): Promise<PythonPackageManager> {
  const runCommand = getSwarmCommandRunner()
  const whichCmd = process.platform === 'win32' ? 'where' : 'which'
  const candidates: Array<Exclude<PythonPackageManager, null>> = [
    'uvx',
    'pipx',
    'pip3',
    'pip',
  ]

  for (const candidate of candidates) {
    const res = await runCommand(whichCmd, [candidate])
    if (res.code === 0) {
      return candidate
    }
  }
  return null
}

export async function installIt2(): Promise<It2InstallResult> {
  const pm = await detectPythonPackageManager()
  if (!pm) {
    return {
      success: false,
      error:
        'No Python package manager found (tried uvx, pipx, pip3, pip). Install uv or pipx first.',
    }
  }

  const runCommand = getSwarmCommandRunner()
  let args: string[]
  let cmd: string = pm

  switch (pm) {
    case 'uvx': {
      // `uv tool install it2` installs `it2` onto PATH
      const uvCheck = await runCommand(
        process.platform === 'win32' ? 'where' : 'which',
        ['uv'],
      )
      if (uvCheck.code === 0) {
        cmd = 'uv'
        args = ['tool', 'install', 'it2']
      } else {
        args = ['it2', '--version']
      }
      break
    }
    case 'pipx':
      args = ['install', 'it2']
      break
    case 'pip3':
    case 'pip':
      args = ['install', '--user', 'it2']
      break
  }

  logForDebugging(`[it2Setup] Installing it2 using ${cmd} ${args.join(' ')}`)
  const result = await runCommand(cmd, args)
  if (result.code !== 0) {
    return {
      success: false,
      packageManager: pm,
      error:
        result.stderr.trim() ||
        result.stdout.trim() ||
        `Command ${cmd} exited with code ${result.code}`,
    }
  }

  resetDetectionCache()
  return {
    success: true,
    packageManager: pm,
  }
}

export async function verifyIt2Setup(): Promise<It2VerifyResult> {
  const available = await isIt2CliAvailable()
  if (!available) {
    return {
      success: false,
      reason: 'not_installed',
      error: 'The `it2` CLI is not installed or not on PATH.',
    }
  }

  const runCommand = getSwarmCommandRunner()
  const result = await runCommand(IT2_COMMAND, ['session', 'list'])
  if (result.code === 0) {
    return { success: true }
  }

  const combined = `${result.stderr}\n${result.stdout}`.toLowerCase()
  if (
    combined.includes('api') ||
    combined.includes('connection refused') ||
    combined.includes('disabled') ||
    combined.includes('permission')
  ) {
    return {
      success: false,
      reason: 'api_disabled',
      error: result.stderr.trim() || 'iTerm2 Python API is not enabled.',
    }
  }

  if (combined.includes('not running')) {
    return {
      success: false,
      reason: 'not_running',
      error: result.stderr.trim() || 'iTerm2 is not currently running.',
    }
  }

  return {
    success: false,
    reason: 'unknown',
    error: result.stderr.trim() || `it2 exited with code ${result.code}`,
  }
}

export function getPythonApiInstructions(): string[] {
  return [
    'Open iTerm2 -> Settings (Cmd+,)',
    'Go to General -> Magic',
    'Check "Enable Python API"',
    'Accept the security prompt if shown',
  ]
}

let sessionIt2SetupComplete = false
let sessionPreferTmux: boolean | undefined

export function markIt2SetupComplete(): void {
  sessionIt2SetupComplete = true
  try {
    saveGlobalConfig(current => ({
      ...current,
      iterm2It2SetupComplete: true,
    }))
  } catch {
    // Config may not be initialized in unit tests
  }
}

export function isIt2SetupComplete(): boolean {
  if (sessionIt2SetupComplete) {
    return true
  }
  try {
    return Boolean(getGlobalConfig().iterm2It2SetupComplete)
  } catch {
    return false
  }
}

export function setPreferTmuxOverIterm2(prefer: boolean): void {
  sessionPreferTmux = prefer
  try {
    saveGlobalConfig(current => ({
      ...current,
      preferTmuxOverIterm2: prefer,
    }))
  } catch {
    // Config may not be initialized in unit tests
  }
}

export function getPreferTmuxOverIterm2(): boolean {
  if (sessionPreferTmux !== undefined) {
    return sessionPreferTmux
  }
  try {
    return Boolean(getGlobalConfig().preferTmuxOverIterm2)
  } catch {
    return false
  }
}

export function resetIt2SetupStateForTesting(): void {
  sessionIt2SetupComplete = false
  sessionPreferTmux = undefined
}
