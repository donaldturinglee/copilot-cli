/**
 * Cross-client MCP configuration discovery and normalization for Claude Desktop,
 * Cursor, VS Code (`mcp.json` and `settings.json`), and Windsurf.
 */

import { existsSync, readFileSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import {
  McpServerConfigSchema,
  type McpServerConfig,
} from '../services/mcp/types.js'

/**
 * Supported external desktop/IDE MCP client identifiers.
 */
export type ExternalMcpClientId =
  | 'claude-desktop'
  | 'cursor'
  | 'vscode'
  | 'windsurf'

/**
 * Ordered list of supported external MCP client identifiers.
 */
export const EXTERNAL_MCP_CLIENT_IDS: readonly ExternalMcpClientId[] = [
  'claude-desktop',
  'cursor',
  'vscode',
  'windsurf',
]

/**
 * Options for reading MCP servers from one or all external clients.
 */
export interface ReadExternalClientMcpOptions {
  client?: ExternalMcpClientId | 'all'
  customPath?: string
  homeDirOverride?: string
}

/**
 * Result returned by `readExternalClientMcpServers`.
 */
export interface ReadExternalClientMcpResult {
  client: string
  paths: string[]
  servers: Record<string, McpServerConfig>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizeStringMap(
  raw: unknown,
): Record<string, string> | undefined {
  if (!isRecord(raw)) {
    return undefined
  }
  const normalized: Record<string, string> = {}
  for (const [key, val] of Object.entries(raw)) {
    if (
      typeof val === 'string' ||
      typeof val === 'number' ||
      typeof val === 'boolean'
    ) {
      normalized[key] = String(val)
    }
  }
  return normalized
}

function normalizeExternalMcpEntry(rawEntry: unknown): unknown {
  if (!isRecord(rawEntry)) {
    return rawEntry
  }

  const normalizedEnv = normalizeStringMap(rawEntry.env)
  const normalizedHeaders = normalizeStringMap(rawEntry.headers)

  if (
    typeof rawEntry.command === 'string' &&
    rawEntry.command.trim().length > 0 &&
    (rawEntry.type === undefined || rawEntry.type === 'stdio')
  ) {
    return {
      ...(rawEntry.type === 'stdio' ? { type: 'stdio' } : {}),
      command: rawEntry.command,
      ...(Array.isArray(rawEntry.args) ? { args: rawEntry.args } : {}),
      ...(normalizedEnv ? { env: normalizedEnv } : {}),
    }
  }

  if (typeof rawEntry.url === 'string' && rawEntry.url.trim().length > 0) {
    const rawType = typeof rawEntry.type === 'string' ? rawEntry.type : ''
    let resolvedType: string
    if (
      rawType === 'http' ||
      rawType === 'streamable-http' ||
      rawType === 'streamableHttp'
    ) {
      resolvedType = 'http'
    } else if (rawType === 'sse') {
      resolvedType = 'sse'
    } else if (rawType === 'ws' || rawType === 'websocket') {
      resolvedType = 'ws'
    } else if (rawType.length > 0) {
      resolvedType = rawType
    } else if (
      rawEntry.url.startsWith('ws://') ||
      rawEntry.url.startsWith('wss://')
    ) {
      resolvedType = 'ws'
    } else {
      resolvedType = 'http'
    }

    return {
      ...rawEntry,
      type: resolvedType,
      ...(normalizedHeaders ? { headers: normalizedHeaders } : {}),
    }
  }

  return rawEntry
}

/**
 * Resolves candidate MCP configuration file paths for `client` on the host OS.
 */
export function getExternalMcpClientConfigPaths(
  client: ExternalMcpClientId,
  homeDirOverride?: string,
): string[] {
  const home = homeDirOverride ?? homedir()

  if (client === 'cursor') {
    return [join(home, '.cursor', 'mcp.json')]
  }

  if (client === 'windsurf') {
    return [join(home, '.codeium', 'windsurf', 'mcp_config.json')]
  }

  if (client === 'claude-desktop') {
    if (process.platform === 'darwin') {
      return [
        join(
          home,
          'Library',
          'Application Support',
          'Claude',
          'claude_desktop_config.json',
        ),
      ]
    }
    if (process.platform === 'win32') {
      const appData = homeDirOverride
        ? join(home, 'AppData', 'Roaming')
        : (process.env.APPDATA ?? join(home, 'AppData', 'Roaming'))
      return [join(appData, 'Claude', 'claude_desktop_config.json')]
    }
    return [join(home, '.config', 'Claude', 'claude_desktop_config.json')]
  }

  // client === 'vscode'
  if (process.platform === 'darwin') {
    const userDir = join(
      home,
      'Library',
      'Application Support',
      'Code',
      'User',
    )
    return [join(userDir, 'mcp.json'), join(userDir, 'settings.json')]
  }
  if (process.platform === 'win32') {
    const appData = homeDirOverride
      ? join(home, 'AppData', 'Roaming')
      : (process.env.APPDATA ?? join(home, 'AppData', 'Roaming'))
    const userDir = join(appData, 'Code', 'User')
    return [join(userDir, 'mcp.json'), join(userDir, 'settings.json')]
  }
  const userDir = join(home, '.config', 'Code', 'User')
  return [join(userDir, 'mcp.json'), join(userDir, 'settings.json')]
}

/**
 * Extracts and validates MCP server definitions from `{ mcpServers }`,
 * `{ servers }` (VS Code `mcp.json`), or `{ mcp: { servers } }` (VS Code `settings.json`).
 */
export function parseExternalMcpServersFromJson(
  rawJson: unknown,
): Record<string, McpServerConfig> {
  if (!isRecord(rawJson)) {
    return {}
  }

  const rawMaps: Array<Record<string, unknown>> = []
  if (isRecord(rawJson.mcp) && isRecord(rawJson.mcp.servers)) {
    rawMaps.push(rawJson.mcp.servers)
  }
  if (isRecord(rawJson.servers)) {
    rawMaps.push(rawJson.servers)
  }
  if (isRecord(rawJson.mcpServers)) {
    rawMaps.push(rawJson.mcpServers)
  }

  const servers: Record<string, McpServerConfig> = {}
  const schema = McpServerConfigSchema()
  for (const map of rawMaps) {
    for (const [name, rawCfg] of Object.entries(map)) {
      const normalized = normalizeExternalMcpEntry(rawCfg)
      const parsed = schema.safeParse(normalized)
      if (parsed.success) {
        servers[name] = parsed.data
      }
    }
  }
  return servers
}

/**
 * Discovers and reads validated MCP server definitions from an external client
 * (`claude-desktop`, `cursor`, `vscode`, `windsurf`) or across `'all'` clients.
 */
export function readExternalClientMcpServers(
  options?: ReadExternalClientMcpOptions,
): ReadExternalClientMcpResult {
  const client = options?.client ?? 'all'
  const candidates: string[] = []

  if (options?.customPath) {
    candidates.push(options.customPath)
  } else if (client === 'all') {
    for (const id of EXTERNAL_MCP_CLIENT_IDS) {
      candidates.push(
        ...getExternalMcpClientConfigPaths(id, options?.homeDirOverride),
      )
    }
  } else {
    candidates.push(
      ...getExternalMcpClientConfigPaths(client, options?.homeDirOverride),
    )
  }

  const paths: string[] = []
  const servers: Record<string, McpServerConfig> = {}

  for (const candidate of candidates) {
    if (!existsSync(candidate)) {
      continue
    }
    paths.push(candidate)
    try {
      const rawJson: unknown = JSON.parse(readFileSync(candidate, 'utf8'))
      const extracted = parseExternalMcpServersFromJson(rawJson)
      for (const [name, cfg] of Object.entries(extracted)) {
        if (!(name in servers)) {
          servers[name] = cfg
        }
      }
    } catch {
      // Skip unreadable or malformed JSON config files while continuing discovery.
    }
  }

  return { client, paths, servers }
}
