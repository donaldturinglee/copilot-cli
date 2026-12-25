/**
 * Standard Anthropic Messages API protocol beta capability headers (used only
 * when `provider === 'anthropic'` for optional protocol features).
 *
 * All Claude Code proprietary, internal, and OAuth beta headers are omitted.
 */

export const CLAUDE_CODE_20250219_BETA_HEADER = ''
export const INTERLEAVED_THINKING_BETA_HEADER =
  'interleaved-thinking-2025-05-14'
export const CONTEXT_1M_BETA_HEADER = 'context-1m-2025-08-07'
export const CONTEXT_MANAGEMENT_BETA_HEADER = 'context-management-2025-06-27'
export const STRUCTURED_OUTPUTS_BETA_HEADER = 'structured-outputs-2025-12-15'
export const WEB_SEARCH_BETA_HEADER = ''
export const TOOL_SEARCH_BETA_HEADER_1P = 'advanced-tool-use-2025-11-20'
export const TOOL_SEARCH_BETA_HEADER_3P = 'tool-search-tool-2025-10-19'
export const EFFORT_BETA_HEADER = 'effort-2025-11-24'
export const TASK_BUDGETS_BETA_HEADER = 'task-budgets-2026-03-13'
export const PROMPT_CACHING_SCOPE_BETA_HEADER =
  'prompt-caching-scope-2026-01-05'
export const FAST_MODE_BETA_HEADER = ''
export const REDACT_THINKING_BETA_HEADER = ''
export const TOKEN_EFFICIENT_TOOLS_BETA_HEADER = ''
export const ADVISOR_BETA_HEADER = ''

export function getSummarizeConnectorTextBetaHeader(): string {
  return ''
}

export function getAfkModeBetaHeader(): string {
  return ''
}

export function getCliInternalBetaHeader(): string {
  return ''
}

export const BEDROCK_EXTRA_PARAMS_HEADERS = new Set<string>()
export const VERTEX_COUNT_TOKENS_ALLOWED_BETAS = new Set<string>()
