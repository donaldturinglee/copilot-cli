import { getFeatureValueCachedMayBeStale } from '../services/analytics/growthbook.js'
import { isEnvTruthy } from './env_utils.js'

function isAgentTeamsFlagSet(): boolean {
  return process.argv.includes('--agent-teams')
}

/**
 * Centralized runtime gate for agent teams / swarm features.
 */
export function isAgentSwarmsEnabled(): boolean {
  if (process.env.USER_TYPE === 'ant') {
    return true
  }

  if (
    !isEnvTruthy(process.env.COPILOT_CLI_EXPERIMENTAL_AGENT_TEAMS) &&
    !isEnvTruthy(process.env.COPILOT_CLI_AGENT_TEAMS) &&
    !isAgentTeamsFlagSet()
  ) {
    return false
  }

  if (!getFeatureValueCachedMayBeStale('copilot_amber_flint', true)) {
    return false
  }

  return true
}
