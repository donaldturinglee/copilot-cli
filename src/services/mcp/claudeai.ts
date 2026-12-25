/**
 * Vendor-neutral stub: remote `claude.ai` MCP proxy connectors are permanently
 * disabled in Copilot CLI.
 */

import type { ScopedMcpServerConfig } from './types.js'

export async function fetchClaudeAiMcpConfigs(): Promise<
  Record<string, ScopedMcpServerConfig>
> {
  return {}
}

export const fetchClaudeAIMcpConfigs = fetchClaudeAiMcpConfigs

export function clearClaudeAiMcpConfigsCache(): void {
  // No-op
}

export const clearClaudeAIMcpConfigsCache = clearClaudeAiMcpConfigsCache
