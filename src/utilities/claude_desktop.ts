/**
 * Reads `claude_desktop_config.json` from macOS, Windows, Linux, or WSL paths
 * for `copilot mcp add-from-claude-desktop`.
 */

import { existsSync, readFileSync } from 'fs'
import type { McpServerConfig } from '../services/mcp/types.js'
import {
  getExternalMcpClientConfigPaths,
  parseExternalMcpServersFromJson,
} from './mcp_client_import.js'

/**
 * Resolves candidate `claude_desktop_config.json` paths for the host OS.
 */
export function getClaudeDesktopConfigPaths(): string[] {
  return getExternalMcpClientConfigPaths('claude-desktop')
}

/**
 * Reads validated `mcpServers` entries from Claude Desktop if installed.
 */
export function readClaudeDesktopMcpServers(customPath?: string): {
  path: string | null
  servers: Record<string, McpServerConfig>
} {
  const candidates = customPath ? [customPath] : getClaudeDesktopConfigPaths()
  for (const candidate of candidates) {
    if (!existsSync(candidate)) {
      continue
    }
    try {
      const parsed: unknown = JSON.parse(readFileSync(candidate, 'utf8'))
      return {
        path: candidate,
        servers: parseExternalMcpServersFromJson(parsed),
      }
    } catch {
      return { path: candidate, servers: {} }
    }
  }
  return { path: null, servers: {} }
}
