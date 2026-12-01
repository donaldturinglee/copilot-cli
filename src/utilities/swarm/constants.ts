import type { ThemeColorKey } from '../../components/design_system/color.js'
import type { AgentColorName } from '../../types/forward.js'

export const TEAM_LEAD_NAME = 'team-lead'
export const SWARM_SESSION_NAME = 'claude-swarm'
export const SWARM_VIEW_WINDOW_NAME = 'swarm-view'
export const TMUX_COMMAND = 'tmux'
export const HIDDEN_SESSION_NAME = 'claude-hidden'

export const AGENT_COLORS: readonly AgentColorName[] = [
  'blue',
  'green',
  'yellow',
  'purple',
  'orange',
  'pink',
  'cyan',
  'red',
] as const

export const AGENT_COLOR_TO_THEME_COLOR: Record<AgentColorName, ThemeColorKey> =
  {
    red: 'error',
    blue: 'permission',
    green: 'success',
    yellow: 'warning',
    purple: 'claude',
    orange: 'claude',
    pink: 'claudeShimmer',
    cyan: 'suggestion',
  }

export function getSwarmSocketName(): string {
  return `claude-swarm-${process.pid}`
}

export const TEAMMATE_COMMAND_ENV_VAR = 'CLAUDE_CODE_TEAMMATE_COMMAND'
export const TEAMMATE_COLOR_ENV_VAR = 'CLAUDE_CODE_AGENT_COLOR'
export const PLAN_MODE_REQUIRED_ENV_VAR = 'CLAUDE_CODE_PLAN_MODE_REQUIRED'
