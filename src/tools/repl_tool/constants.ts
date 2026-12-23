/**
 * Constants and environment gating for `REPLTool`.
 */

import { isEnvTruthy } from '../../utilities/env_utils.js'

export const REPL_TOOL_NAME = 'REPL' as const

export const REPL_ONLY_TOOLS: ReadonlySet<string> = new Set([
  'FileRead',
  'FileEdit',
  'FileWrite',
  'Glob',
  'Grep',
  'Bash',
])

export const DEFAULT_REPL_TIMEOUT_MS = 30_000
export const MAX_REPL_TIMEOUT_MS = 300_000

export function isReplModeEnabled(): boolean {
  return isEnvTruthy(process.env.COPILOT_CLI_REPL_MODE)
}
