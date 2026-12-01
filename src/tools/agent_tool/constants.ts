/**
 * Canonical constants for the `Agent` tool (`Task` legacy alias) and built-in
 * subagent identifiers.
 */

export const AGENT_TOOL_NAME = 'Agent'

// Legacy wire name preserved for backward compatibility (permission rules, hooks, resumed sessions)
export const LEGACY_AGENT_TOOL_NAME = 'Task'

export const AGENT_TOOL_ALIASES = [LEGACY_AGENT_TOOL_NAME] as const

export const VERIFICATION_AGENT_TYPE = 'verification'

// One-shot built-in agents that return a report without continuation trailers
export const ONE_SHOT_BUILTIN_AGENT_TYPES: ReadonlySet<string> = new Set([
  'Explore',
  'Plan',
])
