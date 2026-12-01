/**
 * CLI binary, flag inheritance, and environment propagation helpers for
 * spawning external pane teammates (`TmuxBackend` and `ITermBackend`).
 */

import { quote } from 'shell-quote'
import {
  getAdditionalDirectoriesForClaudeMd,
  getMainLoopModelOverride,
  getSessionBypassPermissionsMode,
} from '../../bootstrap/state.js'
import { getClaudeConfigHomeDir } from '../env_utils.js'
import {
  PLAN_MODE_REQUIRED_ENV_VAR,
  TEAMMATE_COLOR_ENV_VAR,
  TEAMMATE_COMMAND_ENV_VAR,
} from './constants.js'
import { resolveTeammateModel } from './teammate_model.js'

const FORWARDED_ENV_VARS = [
  'CLAUDE_CONFIG_DIR',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'CLAUDE_CODE_TEAM_NAME',
  'CLAUDE_CODE_TASK_LIST_ID',
  'CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS',
  'HTTPS_PROXY',
  'HTTP_PROXY',
  'NO_PROXY',
] as const

export function getTeammateCommand(): string {
  const override = process.env[TEAMMATE_COMMAND_ENV_VAR]
  if (override && override.trim().length > 0) {
    return override.trim()
  }
  return process.execPath
}

export type InheritedCliFlagOptions = {
  planModeRequired?: boolean
  model?: string
  permissionMode?: string
}

export function buildInheritedCliFlags(
  options: InheritedCliFlagOptions = {},
): string[] {
  const flags: string[] = []

  if (options.planModeRequired) {
    flags.push('--permission-mode', 'plan')
  } else if (getSessionBypassPermissionsMode()) {
    flags.push('--dangerously-skip-permissions')
  } else if (options.permissionMode && options.permissionMode !== 'default') {
    flags.push('--permission-mode', options.permissionMode)
  }

  const effectiveModel = resolveTeammateModel(
    options.model ?? getMainLoopModelOverride() ?? undefined,
  )
  if (effectiveModel) {
    flags.push('--model', effectiveModel)
  }

  const additionalDirs = getAdditionalDirectoriesForClaudeMd()
  for (const dir of additionalDirs) {
    flags.push('--add-dir', dir)
  }

  return flags
}

export type TeammateEnvOptions = {
  agentId: string
  agentName: string
  teamName: string
  color?: string
  planModeRequired?: boolean
  parentSessionId?: string
  taskListId?: string
}

export function buildInheritedEnvVars(
  options?: TeammateEnvOptions,
): Record<string, string> {
  const env: Record<string, string> = {
    CLAUDE_CONFIG_DIR: getClaudeConfigHomeDir(),
    CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: '1',
  }

  for (const key of FORWARDED_ENV_VARS) {
    const val = process.env[key]
    if (val !== undefined) {
      env[key] = val
    }
  }

  if (options) {
    env.CLAUDE_CODE_AGENT_ID = options.agentId
    env.CLAUDE_CODE_AGENT_NAME = options.agentName
    env.CLAUDE_CODE_TEAM_NAME = options.teamName
    env.CLAUDE_CODE_TASK_LIST_ID = options.taskListId ?? options.teamName
    if (options.color) {
      env[TEAMMATE_COLOR_ENV_VAR] = options.color
    }
    if (options.planModeRequired) {
      env[PLAN_MODE_REQUIRED_ENV_VAR] = '1'
    }
    if (options.parentSessionId) {
      env.CLAUDE_CODE_PARENT_SESSION_ID = options.parentSessionId
    }
  }

  return env
}

export function formatTeammateShellCommand(params: {
  binaryPath?: string
  cliArgs?: string[]
  envVars: Record<string, string>
  cwd?: string
}): string {
  const envAssignments = Object.entries(params.envVars).map(
    ([key, value]) => `${key}=${quote([value])}`,
  )

  const binary = params.binaryPath ?? getTeammateCommand()
  const args = params.cliArgs ?? []
  const cmdString = [...envAssignments, quote([binary, ...args])].join(' ')

  if (params.cwd) {
    return `cd ${quote([params.cwd])} && ${cmdString}`
  }
  return cmdString
}
