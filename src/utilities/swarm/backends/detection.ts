/**
 * Terminal multiplexer & iTerm2 environment detection for swarm pane backends.
 * Supports injectable command runner and environment overrides for unit testing.
 */

import { logForDebugging } from '../../debug.js'
import { execFileNoThrow } from '../../exec_file_no_throw.js'
import { TMUX_COMMAND } from '../constants.js'
import type { CommandResult, CommandRunner } from './types.js'

export const IT2_COMMAND = 'it2'

export type DetectionTestOverrides = {
  insideTmux?: boolean
  leaderPaneId?: string | null
  tmuxAvailable?: boolean
  inITerm2?: boolean
  it2CliAvailable?: boolean
}

const defaultCommandRunner: CommandRunner = async (
  command: string,
  args: string[],
): Promise<CommandResult> => {
  return execFileNoThrow(command, args, { useCwd: false })
}

let activeCommandRunner: CommandRunner = defaultCommandRunner
let testOverrides: DetectionTestOverrides | null = null

let cachedTmuxAvailable: boolean | null = null
let cachedIt2Available: boolean | null = null

export function getSwarmCommandRunner(): CommandRunner {
  return activeCommandRunner
}

export function setSwarmCommandRunnerForTesting(
  runner: CommandRunner | null,
): void {
  activeCommandRunner = runner ?? defaultCommandRunner
  cachedTmuxAvailable = null
  cachedIt2Available = null
}

export function setDetectionOverridesForTesting(
  overrides: DetectionTestOverrides | null,
): void {
  testOverrides = overrides
  cachedTmuxAvailable = null
  cachedIt2Available = null
}

export function resetDetectionCache(): void {
  cachedTmuxAvailable = null
  cachedIt2Available = null
  testOverrides = null
  activeCommandRunner = defaultCommandRunner
}

export function isInsideTmuxSync(): boolean {
  if (testOverrides?.insideTmux !== undefined) {
    return testOverrides.insideTmux
  }
  return Boolean(process.env.TMUX)
}

export async function isInsideTmux(): Promise<boolean> {
  return isInsideTmuxSync()
}

export function getLeaderPaneId(): string | null {
  if (testOverrides && 'leaderPaneId' in testOverrides) {
    return testOverrides.leaderPaneId ?? null
  }
  return process.env.TMUX_PANE ?? null
}

export async function isTmuxAvailable(): Promise<boolean> {
  if (testOverrides?.tmuxAvailable !== undefined) {
    return testOverrides.tmuxAvailable
  }
  if (cachedTmuxAvailable !== null) {
    return cachedTmuxAvailable
  }
  const result = await activeCommandRunner(TMUX_COMMAND, ['-V'])
  cachedTmuxAvailable = result.code === 0
  logForDebugging(`[SwarmDetection] tmux available: ${cachedTmuxAvailable}`)
  return cachedTmuxAvailable
}

export function isInITerm2(): boolean {
  if (testOverrides?.inITerm2 !== undefined) {
    return testOverrides.inITerm2
  }
  if (process.env.TERM_PROGRAM === 'iTerm.app') {
    return true
  }
  if (process.env.ITERM_SESSION_ID) {
    return true
  }
  return false
}

export function getLeaderITermSessionId(): string | null {
  const raw = process.env.ITERM_SESSION_ID
  if (!raw) {
    return null
  }
  // Format is typically "w0t0p0:UUID"; it2 CLI accepts either full ID or UUID,
  // extract UUID after ':' if present for clean matching against `it2 session list`.
  const colonIdx = raw.indexOf(':')
  return colonIdx >= 0 ? raw.slice(colonIdx + 1) : raw
}

export async function isIt2CliAvailable(): Promise<boolean> {
  if (testOverrides?.it2CliAvailable !== undefined) {
    return testOverrides.it2CliAvailable
  }
  if (cachedIt2Available !== null) {
    return cachedIt2Available
  }
  const whichCmd = process.platform === 'win32' ? 'where' : 'which'
  const result = await activeCommandRunner(whichCmd, [IT2_COMMAND])
  cachedIt2Available = result.code === 0
  logForDebugging(`[SwarmDetection] it2 CLI available: ${cachedIt2Available}`)
  return cachedIt2Available
}
