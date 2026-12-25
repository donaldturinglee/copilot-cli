/**
 * Subagent model resolution with `COPILOT_CLI_SUBAGENT_MODEL` override
 * and vendor-neutral tier inheritance.
 */

import type { PermissionMode } from '../../types/permissions.js'
import { isModelFamilyAlias, MODEL_ALIASES } from './aliases.js'
import {
  getCanonicalName,
  getRuntimeMainLoopModel,
  parseUserSpecifiedModel,
} from './model.js'

export const AGENT_MODEL_OPTIONS = [
  'balanced',
  'reasoning',
  'fast',
  ...MODEL_ALIASES,
  'inherit',
] as const

export type AgentModelOption = (typeof AGENT_MODEL_OPTIONS)[number]

export function getAgentModel(
  agentModel: string | undefined,
  parentModel: string,
  toolSpecifiedModel?: string,
  permissionMode: PermissionMode = 'default',
): string {
  const envSubagentModel = process.env.COPILOT_CLI_SUBAGENT_MODEL
  const rawSpec = envSubagentModel || toolSpecifiedModel || agentModel

  if (!rawSpec || rawSpec.toLowerCase() === 'inherit') {
    return getRuntimeMainLoopModel({
      permissionMode,
      mainLoopModel: parentModel,
    })
  }

  const lowerSpec = rawSpec.trim().toLowerCase()

  if (isModelFamilyAlias(lowerSpec)) {
    const parentCanonical = getCanonicalName(parentModel)
    if (parentCanonical.includes(lowerSpec)) {
      return parentModel
    }
  }

  return parseUserSpecifiedModel(rawSpec)
}
