/**
 * Registry of built-in subagent definitions (`general-purpose`, `Explore`,
 * `Plan`, `verification`, `statusline-setup`, `claude-code-guide`).
 */

import { getIsNonInteractiveSession } from '../../bootstrap/state.js'
import { isEnvDefinedFalsy, isEnvTruthy } from '../../utilities/env_utils.js'
import { CLAUDE_CODE_GUIDE_AGENT } from './built_in/claude_code_guide_agent.js'
import { EXPLORE_AGENT } from './built_in/explore_agent.js'
import { GENERAL_PURPOSE_AGENT } from './built_in/general_purpose_agent.js'
import { PLAN_AGENT } from './built_in/plan_agent.js'
import { STATUSLINE_SETUP_AGENT } from './built_in/statusline_setup.js'
import { VERIFICATION_AGENT } from './built_in/verification_agent.js'
import type { AgentDefinition } from './load_agents_dir.js'

export function areExplorePlanAgentsEnabled(): boolean {
  const envVal = process.env.COPILOT_FEATURE_BUILTIN_EXPLORE_PLAN_AGENTS
  if (isEnvDefinedFalsy(envVal)) {
    return false
  }
  return true
}

export function isVerificationAgentEnabled(): boolean {
  const envVal = process.env.COPILOT_FEATURE_VERIFICATION_AGENT
  if (isEnvDefinedFalsy(envVal)) {
    return false
  }
  return true
}

export function getBuiltInAgents(): AgentDefinition[] {
  const disableBuiltIns =
    isEnvTruthy(process.env.COPILOT_AGENT_SDK_DISABLE_BUILTIN_AGENTS) ||
    isEnvTruthy(process.env.COPILOT_AGENT_SDK_DISABLE_BUILTIN_AGENTS)
  if (disableBuiltIns && getIsNonInteractiveSession()) {
    return []
  }

  const agents: AgentDefinition[] = [
    GENERAL_PURPOSE_AGENT,
    STATUSLINE_SETUP_AGENT,
  ]

  if (areExplorePlanAgentsEnabled()) {
    agents.push(EXPLORE_AGENT, PLAN_AGENT)
  }

  const entrypoint =
    process.env.COPILOT_CLI_ENTRYPOINT ?? process.env.COPILOT_CLI_ENTRYPOINT
  const isSdkEntrypoint =
    entrypoint === 'sdk-ts' ||
    entrypoint === 'sdk-py' ||
    entrypoint === 'sdk-cli'
  if (!isSdkEntrypoint) {
    agents.push(CLAUDE_CODE_GUIDE_AGENT)
  }

  if (isVerificationAgentEnabled()) {
    agents.push(VERIFICATION_AGENT)
  }

  return agents
}
