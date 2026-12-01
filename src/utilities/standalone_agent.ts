/**
 * Standalone `--agent` and `--agents <json>` CLI configuration resolution
 * and session context helpers.
 */

import { z } from 'zod/v4'
import type { AppState } from '../state/app_state_store.js'
import type { AgentColorName, EffortValue } from '../types/forward.js'
import type { PermissionMode } from '../types/permissions.js'
import { isTeammateAgentContext } from './agent_context.js'
import { EFFORT_LEVELS } from './effort.js'
import { jsonParse } from './slow_operations.js'
import { PERMISSION_MODES } from './permissions/permission_mode.js'

export interface StandaloneAgentContext {
  name: string
  color?: AgentColorName
  agentType?: string
}

export interface StandaloneAgentJsonEntry {
  description: string
  prompt: string
  tools?: string[]
  disallowedTools?: string[]
  model?: string
  effort?: EffortValue
  permissionMode?: PermissionMode
  maxTurns?: number
  skills?: string[]
  initialPrompt?: string
  memory?: 'user' | 'project' | 'local'
  background?: boolean
  isolation?: 'worktree'
  color?: AgentColorName
}

export interface ResolvedStandaloneAgent {
  agentType: string
  description: string
  systemPrompt: string
  tools?: string[]
  disallowedTools?: string[]
  model?: string
  effort?: EffortValue
  permissionMode?: PermissionMode
  maxTurns?: number
  skills?: string[]
  initialPrompt?: string
  memory?: 'user' | 'project' | 'local'
  background?: boolean
  isolation?: 'worktree'
  color?: AgentColorName
  source: 'flagSettings' | 'discovered'
}

const VALID_COLORS = [
  'red',
  'blue',
  'green',
  'yellow',
  'purple',
  'orange',
  'pink',
  'cyan',
] as const

const standaloneAgentEntrySchema = z.object({
  description: z.string().min(1, 'Description cannot be empty'),
  prompt: z.string().min(1, 'Prompt cannot be empty'),
  tools: z.array(z.string()).optional(),
  disallowedTools: z.array(z.string()).optional(),
  model: z
    .string()
    .trim()
    .min(1)
    .transform(m => (m.toLowerCase() === 'inherit' ? 'inherit' : m))
    .optional(),
  effort: z.union([z.enum(EFFORT_LEVELS), z.number().int()]).optional(),
  permissionMode: z.enum(PERMISSION_MODES).optional(),
  maxTurns: z.number().int().positive().optional(),
  skills: z.array(z.string()).optional(),
  initialPrompt: z.string().optional(),
  memory: z.enum(['user', 'project', 'local']).optional(),
  background: z.boolean().optional(),
  isolation: z.enum(['worktree']).optional(),
  color: z.enum(VALID_COLORS).optional(),
})

const standaloneAgentsRecordSchema = z.record(
  z.string().min(1),
  standaloneAgentEntrySchema,
)

function getActiveTeamName(appState?: AppState): string | undefined {
  if (isTeammateAgentContext()) {
    return 'teammate'
  }
  const envTeam =
    process.env.COPILOT_CLI_TEAM_NAME ?? process.env.CLAUDE_CODE_TEAM_NAME
  if (envTeam && envTeam.trim().length > 0) {
    return envTeam.trim()
  }
  const teamCtx = appState?.teamContext as { teamName?: string } | undefined
  if (teamCtx?.teamName) {
    return teamCtx.teamName
  }
  return undefined
}

/**
 * Returns the standalone agent display name when set and not operating inside
 * a swarm team (where teammate identity takes precedence).
 */
export function getStandaloneAgentName(appState: AppState): string | undefined {
  if (getActiveTeamName(appState)) {
    return undefined
  }
  const ctx = appState.standaloneAgentContext as
    | StandaloneAgentContext
    | undefined
  return ctx?.name
}

/**
 * Returns the standalone agent color when set and not operating inside a swarm team.
 */
export function getStandaloneAgentColor(
  appState: AppState,
): AgentColorName | undefined {
  if (getActiveTeamName(appState)) {
    return undefined
  }
  const ctx = appState.standaloneAgentContext as
    | StandaloneAgentContext
    | undefined
  return ctx?.color
}

/**
 * Parses and validates `--agents <json>` CLI configuration into a typed map.
 * Throws a descriptive `Error` if `rawJson` is malformed JSON or fails schema validation.
 */
export function parseStandaloneAgentsJson(
  rawJson: string | Record<string, unknown> | undefined,
): Record<string, StandaloneAgentJsonEntry> {
  if (!rawJson) {
    return {}
  }
  let parsedValue: unknown = rawJson
  if (typeof rawJson === 'string') {
    const trimmed = rawJson.trim()
    if (!trimmed) {
      return {}
    }
    try {
      parsedValue = jsonParse(trimmed)
    } catch (err) {
      throw new Error(
        `Invalid --agents JSON: ${err instanceof Error ? err.message : String(err)}`,
      )
    }
  }
  const validated = standaloneAgentsRecordSchema.safeParse(parsedValue)
  if (!validated.success) {
    throw new Error(`Invalid --agents configuration: ${validated.error.message}`)
  }
  return validated.data
}

/**
 * Resolves a standalone `--agent <name>` invocation against inline `--agents`
 * JSON definitions first, falling back to discovered agent definitions.
 */
export function resolveStandaloneAgentConfig(params: {
  agentFlag?: string
  agentsJson?: string | Record<string, unknown>
  discoveredAgents?: ReadonlyArray<{
    agentType: string
    whenToUse: string
    tools?: string[]
    disallowedTools?: string[]
    model?: string
    effort?: EffortValue
    permissionMode?: PermissionMode
    maxTurns?: number
    skills?: string[]
    initialPrompt?: string
    memory?: 'user' | 'project' | 'local'
    background?: boolean
    isolation?: 'worktree'
    color?: AgentColorName
    getSystemPrompt: (...args: never[]) => string
  }>
}): ResolvedStandaloneAgent | undefined {
  const target = params.agentFlag?.trim()
  const inlineMap = parseStandaloneAgentsJson(params.agentsJson)
  if (!target) {
    return undefined
  }

  const fromInline = inlineMap[target]
  if (fromInline) {
    return {
      agentType: target,
      description: fromInline.description,
      systemPrompt: fromInline.prompt,
      tools: fromInline.tools,
      disallowedTools: fromInline.disallowedTools,
      model: fromInline.model,
      effort: fromInline.effort,
      permissionMode: fromInline.permissionMode,
      maxTurns: fromInline.maxTurns,
      skills: fromInline.skills,
      initialPrompt: fromInline.initialPrompt,
      memory: fromInline.memory,
      background: fromInline.background,
      isolation: fromInline.isolation,
      color: fromInline.color,
      source: 'flagSettings',
    }
  }

  const fromDiscovered = params.discoveredAgents?.find(
    a => a.agentType === target,
  )
  if (fromDiscovered) {
    return {
      agentType: fromDiscovered.agentType,
      description: fromDiscovered.whenToUse,
      systemPrompt: fromDiscovered.getSystemPrompt(),
      tools: fromDiscovered.tools,
      disallowedTools: fromDiscovered.disallowedTools,
      model: fromDiscovered.model,
      effort: fromDiscovered.effort,
      permissionMode: fromDiscovered.permissionMode,
      maxTurns: fromDiscovered.maxTurns,
      skills: fromDiscovered.skills,
      initialPrompt: fromDiscovered.initialPrompt,
      memory: fromDiscovered.memory,
      background: fromDiscovered.background,
      isolation: fromDiscovered.isolation,
      color: fromDiscovered.color,
      source: 'discovered',
    }
  }

  return undefined
}
