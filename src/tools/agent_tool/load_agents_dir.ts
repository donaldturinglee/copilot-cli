/**
 * 6-tier Agent Definition Loader (`src/tools/agent_tool/load_agents_dir.ts`):
 *
 * Precedence (lowest -> highest):
 *   1. `built-in` (`general-purpose`, `Explore`, `Plan`, `verification`, etc.)
 *   2. `plugin` (`agents/*.md` from enabled plugins)
 *   3. `userSettings` (`~/.copilot/agents/*.md`)
 *   4. `projectSettings` / `localSettings` (`.copilot/agents/*.md`)
 *   5. `flagSettings` (`--agents <json>` CLI flag)
 *   6. `policySettings` (managed enterprise policy agents — highest, non-overridable)
 */

import memoize from 'lodash-es/memoize.js'
import { basename } from 'path'
import { z } from 'zod/v4'
import { isAutoMemoryEnabled } from '../../memdir/paths.js'
import { HooksSchema, type HooksSettings } from '../../schemas/hooks.js'
import {
  logEvent,
  type VerifiedNonSensitiveAnalyticsMetadata,
} from '../../services/analytics/index.js'
import {
  type McpServerConfig,
  McpServerConfigSchema,
} from '../../services/mcp/types.js'
import type { ToolUseContext } from '../../tool.js'
import type { SettingSource } from '../../types/forward.js'
import type { LoadedPlugin } from '../../types/plugin.js'
import { logForDebugging } from '../../utilities/debug.js'
import {
  EFFORT_LEVELS,
  type EffortValue,
  parseEffortValue,
} from '../../utilities/effort.js'
import { isEnvTruthy } from '../../utilities/env_utils.js'
import { isFeatureEnabled } from '../../utilities/feature_flags.js'
import { parsePositiveIntFromFrontmatter } from '../../utilities/frontmatter_parser.js'
import { lazySchema } from '../../utilities/lazy_schema.js'
import { logError } from '../../utilities/log.js'
import {
  loadMarkdownFilesForSubdir,
  parseSlashCommandToolsFromFrontmatter,
} from '../../utilities/markdown_config_loader.js'
import {
  PERMISSION_MODES,
  type PermissionMode,
} from '../../utilities/permissions/permission_mode.js'
import {
  clearPluginAgentCache,
  loadPluginAgents,
  type PluginAgentDefinition as RawPluginAgentDefinition,
} from '../../utilities/plugins/load_plugin_agents.js'
import { jsonParse, jsonStringify } from '../../utilities/slow_operations.js'
import {
  FILE_EDIT_TOOL_NAME,
  FILE_READ_TOOL_NAME,
  FILE_WRITE_TOOL_NAME,
} from '../../constants/tools.js'
import {
  AGENT_COLORS,
  type AgentColorName,
  setAgentColor,
} from './agent_color_manager.js'
import {
  type AgentMemoryScope,
  loadAgentMemoryPrompt,
} from './agent_memory.js'
import {
  checkAgentMemorySnapshot,
  initializeFromSnapshot,
} from './agent_memory_snapshot.js'
import { getBuiltInAgents } from './built_in_agents.js'

export type AgentMcpServerSpec = string | { [name: string]: McpServerConfig }

const AgentMcpServerSpecSchema = lazySchema(() =>
  z.union([z.string(), z.record(z.string(), McpServerConfigSchema())]),
)

const AgentJsonSchema = lazySchema(() =>
  z.object({
    description: z.string().min(1, 'Description cannot be empty'),
    tools: z.array(z.string()).optional(),
    disallowedTools: z.array(z.string()).optional(),
    prompt: z.string().min(1, 'Prompt cannot be empty'),
    model: z
      .string()
      .trim()
      .min(1, 'Model cannot be empty')
      .transform(m => (m.toLowerCase() === 'inherit' ? 'inherit' : m))
      .optional(),
    effort: z.union([z.enum(EFFORT_LEVELS), z.number().int()]).optional(),
    permissionMode: z.enum(PERMISSION_MODES).optional(),
    mcpServers: z.array(AgentMcpServerSpecSchema()).optional(),
    hooks: HooksSchema().optional(),
    maxTurns: z.number().int().positive().optional(),
    skills: z.array(z.string()).optional(),
    initialPrompt: z.string().optional(),
    memory: z.enum(['user', 'project', 'local']).optional(),
    background: z.boolean().optional(),
    isolation: (process.env.USER_TYPE === 'ant'
      ? z.enum(['worktree', 'remote'])
      : z.enum(['worktree'])
    ).optional(),
    color: z.enum(AGENT_COLORS).optional(),
  }),
)

const AgentsJsonSchema = lazySchema(() =>
  z.record(z.string(), AgentJsonSchema()),
)

export interface BaseAgentDefinition {
  agentType: string
  whenToUse: string
  tools?: string[]
  disallowedTools?: string[]
  skills?: string[]
  mcpServers?: AgentMcpServerSpec[]
  hooks?: HooksSettings
  color?: AgentColorName
  model?: string
  effort?: EffortValue
  permissionMode?: PermissionMode
  maxTurns?: number
  filename?: string
  baseDir?: string
  criticalSystemReminder_EXPERIMENTAL?: string
  requiredMcpServers?: string[]
  background?: boolean
  initialPrompt?: string
  memory?: AgentMemoryScope
  isolation?: 'worktree' | 'remote'
  pendingSnapshotUpdate?: { snapshotTimestamp: string }
  omitClaudeMd?: boolean
}

export type BuiltInAgentDefinition = BaseAgentDefinition & {
  source: 'built-in'
  baseDir: 'built-in'
  callback?: () => void
  getSystemPrompt: (params?: {
    toolUseContext?: Pick<ToolUseContext, 'options'>
  }) => string
}

export type CustomAgentDefinition = BaseAgentDefinition & {
  getSystemPrompt: (params?: {
    toolUseContext?: Pick<ToolUseContext, 'options'>
  }) => string
  source: SettingSource
  filename?: string
  baseDir?: string
}

export type PluginAgentDefinition = BaseAgentDefinition & {
  getSystemPrompt: (params?: {
    toolUseContext?: Pick<ToolUseContext, 'options'>
  }) => string
  source: 'plugin'
  filename?: string
  plugin: string
}

export type AgentDefinition =
  | BuiltInAgentDefinition
  | CustomAgentDefinition
  | PluginAgentDefinition

export function isBuiltInAgent(
  agent: AgentDefinition,
): agent is BuiltInAgentDefinition {
  return agent.source === 'built-in'
}

export function isCustomAgent(
  agent: AgentDefinition,
): agent is CustomAgentDefinition {
  return agent.source !== 'built-in' && agent.source !== 'plugin'
}

export function isPluginAgent(
  agent: AgentDefinition,
): agent is PluginAgentDefinition {
  return agent.source === 'plugin'
}

export interface AgentDefinitionsResult {
  activeAgents: AgentDefinition[]
  allAgents: AgentDefinition[]
  failedFiles?: Array<{ path: string; error: string }>
  allowedAgentTypes?: string[]
}

/**
 * Parses `tools` or `disallowedTools` from YAML frontmatter (`string` or `string[]`),
 * splitting comma-separated specs while respecting parenthesized rules like `Agent(a, b)`.
 */
export function parseAgentToolsFromFrontmatter(
  toolsValue: unknown,
): string[] | undefined {
  if (toolsValue === undefined || toolsValue === null) {
    return undefined
  }
  const rawItems: string[] = []
  if (Array.isArray(toolsValue)) {
    for (const item of toolsValue) {
      if (typeof item === 'string') {
        rawItems.push(item)
      }
    }
  } else if (typeof toolsValue === 'string') {
    rawItems.push(toolsValue)
  } else {
    return undefined
  }

  const result: string[] = []
  for (const entry of rawItems) {
    let current = ''
    let parenDepth = 0
    for (let i = 0; i < entry.length; i++) {
      const ch = entry[i]!
      if (ch === '(') {
        parenDepth++
        current += ch
      } else if (ch === ')') {
        parenDepth = Math.max(0, parenDepth - 1)
        current += ch
      } else if (ch === ',' && parenDepth === 0) {
        const trimmed = current.trim()
        if (trimmed) result.push(trimmed)
        current = ''
      } else {
        current += ch
      }
    }
    const trailing = current.trim()
    if (trailing) result.push(trailing)
  }

  if (result.includes('*')) {
    return ['*']
  }
  return result
}

/**
 * Resolves the winning active agent per `agentType` across all 6 precedence tiers:
 * `built-in < plugin < userSettings < projectSettings/localSettings < flagSettings < policySettings`.
 */
export function getActiveAgentsFromList(
  allAgents: readonly AgentDefinition[],
): AgentDefinition[] {
  const builtInAgents = allAgents.filter(a => a.source === 'built-in')
  const pluginAgents = allAgents.filter(a => a.source === 'plugin')
  const userAgents = allAgents.filter(a => a.source === 'userSettings')
  const projectAgents = allAgents.filter(a => a.source === 'projectSettings')
  const localAgents = allAgents.filter(a => a.source === 'localSettings')
  const flagAgents = allAgents.filter(a => a.source === 'flagSettings')
  const managedAgents = allAgents.filter(a => a.source === 'policySettings')

  const agentGroups = [
    builtInAgents,
    pluginAgents,
    userAgents,
    projectAgents,
    localAgents,
    flagAgents,
    managedAgents,
  ]

  const agentMap = new Map<string, AgentDefinition>()
  for (const group of agentGroups) {
    for (const agent of group) {
      agentMap.set(agent.agentType, agent)
    }
  }

  return Array.from(agentMap.values())
}

export function hasRequiredMcpServers(
  agent: AgentDefinition,
  availableServers: readonly string[],
): boolean {
  if (!agent.requiredMcpServers || agent.requiredMcpServers.length === 0) {
    return true
  }
  return agent.requiredMcpServers.every(pattern =>
    availableServers.some(server =>
      server.toLowerCase().includes(pattern.toLowerCase()),
    ),
  )
}

export function filterAgentsByMcpRequirements(
  agents: readonly AgentDefinition[],
  availableServers: readonly string[],
): AgentDefinition[] {
  return agents.filter(agent => hasRequiredMcpServers(agent, availableServers))
}

function adaptPluginAgent(raw: RawPluginAgentDefinition): PluginAgentDefinition {
  let tools = raw.tools
  if (isAutoMemoryEnabled() && raw.memory && tools !== undefined) {
    const toolSet = new Set(tools)
    for (const reqTool of [
      FILE_WRITE_TOOL_NAME,
      FILE_EDIT_TOOL_NAME,
      FILE_READ_TOOL_NAME,
    ]) {
      if (!toolSet.has(reqTool)) {
        tools = [...tools, reqTool]
      }
    }
  }

  const color =
    raw.color && (AGENT_COLORS as readonly string[]).includes(raw.color)
      ? (raw.color as AgentColorName)
      : undefined

  return {
    agentType: raw.agentType,
    whenToUse: raw.description,
    source: 'plugin',
    plugin: raw.pluginSource,
    ...(tools !== undefined ? { tools } : {}),
    ...(raw.disallowedTools !== undefined
      ? { disallowedTools: raw.disallowedTools }
      : {}),
    ...(raw.skills !== undefined ? { skills: raw.skills } : {}),
    ...(color ? { color } : {}),
    ...(raw.model ? { model: raw.model } : {}),
    ...(raw.background !== undefined ? { background: raw.background } : {}),
    ...(raw.memory ? { memory: raw.memory } : {}),
    ...(raw.isolation ? { isolation: raw.isolation } : {}),
    ...(raw.effort !== undefined ? { effort: raw.effort } : {}),
    ...(raw.maxTurns !== undefined ? { maxTurns: raw.maxTurns } : {}),
    getSystemPrompt: () => {
      if (isAutoMemoryEnabled() && raw.memory) {
        return `${raw.systemPrompt}\n\n${loadAgentMemoryPrompt(raw.agentType, raw.memory)}`
      }
      return raw.systemPrompt
    },
  }
}

async function initializeAgentMemorySnapshots(
  agents: readonly CustomAgentDefinition[],
): Promise<void> {
  await Promise.all(
    agents.map(async agent => {
      if (agent.memory !== 'user') return
      const result = await checkAgentMemorySnapshot(
        agent.agentType,
        agent.memory,
      )
      if (result.action === 'initialize' && result.snapshotTimestamp) {
        await initializeFromSnapshot(
          agent.agentType,
          agent.memory,
          result.snapshotTimestamp,
        )
      } else if (
        result.action === 'prompt-update' &&
        result.snapshotTimestamp
      ) {
        agent.pendingSnapshotUpdate = {
          snapshotTimestamp: result.snapshotTimestamp,
        }
      }
    }),
  )
}

function extractFlagAgentsFromEnvOrArgv(): AgentDefinition[] {
  const envRaw =
    process.env.COPILOT_CLI_AGENTS_JSON ?? process.env.COPILOT_CLI_AGENTS_JSON
  if (envRaw && envRaw.trim().length > 0) {
    try {
      return parseAgentsFromJson(jsonParse(envRaw), 'flagSettings')
    } catch {
      return []
    }
  }
  const idx = process.argv.indexOf('--agents')
  if (idx !== -1 && idx + 1 < process.argv.length) {
    const argVal = process.argv[idx + 1]
    if (argVal && argVal.trim().startsWith('{')) {
      try {
        return parseAgentsFromJson(jsonParse(argVal), 'flagSettings')
      } catch {
        return []
      }
    }
  }
  return []
}

export interface LoadAgentDefinitionsOptions {
  flagAgentsJson?: unknown
  pluginsOverride?: readonly LoadedPlugin[]
}

export async function loadAgentDefinitions(
  cwd: string,
  options?: LoadAgentDefinitionsOptions,
): Promise<AgentDefinitionsResult> {
  if (
    isEnvTruthy(process.env.COPILOT_CLI_SIMPLE) ||
    isEnvTruthy(process.env.COPILOT_CLI_SIMPLE)
  ) {
    const builtInAgents = getBuiltInAgents()
    return {
      activeAgents: builtInAgents,
      allAgents: builtInAgents,
    }
  }

  try {
    const markdownFiles = loadMarkdownFilesForSubdir('agents', cwd)
    const failedFiles: Array<{ path: string; error: string }> = []

    const customAgents: CustomAgentDefinition[] = []
    for (const {
      filePath,
      baseDir,
      frontmatter,
      content,
      source,
    } of markdownFiles) {
      const agent = parseAgentFromMarkdown(
        filePath,
        baseDir,
        frontmatter,
        content,
        source,
      )
      if (!agent) {
        if (!frontmatter['name']) {
          continue
        }
        const errorMsg = getParseError(frontmatter)
        failedFiles.push({ path: filePath, error: errorMsg })
        logForDebugging(`Failed to parse agent from ${filePath}: ${errorMsg}`)
        logEvent('copilot_agent_parse_error', {
          error: errorMsg as VerifiedNonSensitiveAnalyticsMetadata,
          location: source as VerifiedNonSensitiveAnalyticsMetadata,
        })
        continue
      }
      customAgents.push(agent)
    }

    const rawPluginAgentsPromise = loadPluginAgents(options?.pluginsOverride)
    if (isFeatureEnabled('AGENT_MEMORY_SNAPSHOT') && isAutoMemoryEnabled()) {
      await Promise.all([
        rawPluginAgentsPromise,
        initializeAgentMemorySnapshots(customAgents),
      ])
    }
    const rawPluginAgents = await rawPluginAgentsPromise
    const pluginAgents = rawPluginAgents.map(adaptPluginAgent)

    const flagAgents =
      options?.flagAgentsJson !== undefined
        ? typeof options.flagAgentsJson === 'string'
          ? parseAgentsFromJson(
              jsonParse(options.flagAgentsJson),
              'flagSettings',
            )
          : parseAgentsFromJson(options.flagAgentsJson, 'flagSettings')
        : extractFlagAgentsFromEnvOrArgv()

    const builtInAgents = getBuiltInAgents()

    const allAgentsList: AgentDefinition[] = [
      ...builtInAgents,
      ...pluginAgents,
      ...customAgents,
      ...flagAgents,
    ]

    const activeAgents = getActiveAgentsFromList(allAgentsList)
    for (const agent of activeAgents) {
      if (agent.color) {
        setAgentColor(agent.agentType, agent.color)
      }
    }

    return {
      activeAgents,
      allAgents: allAgentsList,
      failedFiles: failedFiles.length > 0 ? failedFiles : undefined,
    }
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    logForDebugging(`Error loading agent definitions: ${msg}`)
    logError(error)
    const builtInAgents = getBuiltInAgents()
    return {
      activeAgents: builtInAgents,
      allAgents: builtInAgents,
      failedFiles: [{ path: 'unknown', error: msg }],
    }
  }
}

export const getAgentDefinitionsWithOverrides = memoize(
  async (cwd: string): Promise<AgentDefinitionsResult> =>
    loadAgentDefinitions(cwd),
)

export function clearAgentDefinitionsCache(): void {
  getAgentDefinitionsWithOverrides.cache.clear?.()
  clearPluginAgentCache()
}

function getParseError(frontmatter: Record<string, unknown>): string {
  const agentType = frontmatter['name']
  const description = frontmatter['description']

  if (!agentType || typeof agentType !== 'string') {
    return 'Missing required "name" field in frontmatter'
  }
  if (!description || typeof description !== 'string') {
    return 'Missing required "description" field in frontmatter'
  }
  return 'Unknown parsing error'
}

function parseHooksFromFrontmatter(
  frontmatter: Record<string, unknown>,
  agentType: string,
): HooksSettings | undefined {
  if (!frontmatter.hooks) {
    return undefined
  }
  const result = HooksSchema().safeParse(frontmatter.hooks)
  if (!result.success) {
    logForDebugging(
      `Invalid hooks in agent '${agentType}': ${result.error.message}`,
    )
    return undefined
  }
  return result.data
}

export function parseAgentFromJson(
  name: string,
  definition: unknown,
  source: SettingSource = 'flagSettings',
): CustomAgentDefinition | null {
  try {
    const parsed = AgentJsonSchema().parse(definition)

    let tools = parseAgentToolsFromFrontmatter(parsed.tools)
    if (isAutoMemoryEnabled() && parsed.memory && tools !== undefined) {
      const toolSet = new Set(tools)
      for (const tool of [
        FILE_WRITE_TOOL_NAME,
        FILE_EDIT_TOOL_NAME,
        FILE_READ_TOOL_NAME,
      ]) {
        if (!toolSet.has(tool)) {
          tools = [...tools, tool]
        }
      }
    }

    const disallowedTools =
      parsed.disallowedTools !== undefined
        ? parseAgentToolsFromFrontmatter(parsed.disallowedTools)
        : undefined

    const systemPrompt = parsed.prompt

    const agent: CustomAgentDefinition = {
      agentType: name,
      whenToUse: parsed.description,
      ...(tools !== undefined ? { tools } : {}),
      ...(disallowedTools !== undefined ? { disallowedTools } : {}),
      getSystemPrompt: () => {
        if (isAutoMemoryEnabled() && parsed.memory) {
          return `${systemPrompt}\n\n${loadAgentMemoryPrompt(name, parsed.memory)}`
        }
        return systemPrompt
      },
      source,
      ...(parsed.color ? { color: parsed.color } : {}),
      ...(parsed.model ? { model: parsed.model } : {}),
      ...(parsed.effort !== undefined ? { effort: parsed.effort } : {}),
      ...(parsed.permissionMode
        ? { permissionMode: parsed.permissionMode }
        : {}),
      ...(parsed.mcpServers && parsed.mcpServers.length > 0
        ? { mcpServers: parsed.mcpServers }
        : {}),
      ...(parsed.hooks ? { hooks: parsed.hooks } : {}),
      ...(parsed.maxTurns !== undefined ? { maxTurns: parsed.maxTurns } : {}),
      ...(parsed.skills && parsed.skills.length > 0
        ? { skills: parsed.skills }
        : {}),
      ...(parsed.initialPrompt ? { initialPrompt: parsed.initialPrompt } : {}),
      ...(parsed.background ? { background: parsed.background } : {}),
      ...(parsed.memory ? { memory: parsed.memory } : {}),
      ...(parsed.isolation ? { isolation: parsed.isolation } : {}),
    }

    return agent
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    logForDebugging(`Error parsing agent '${name}' from JSON: ${msg}`)
    logError(error)
    return null
  }
}

export function parseAgentsFromJson(
  agentsJson: unknown,
  source: SettingSource = 'flagSettings',
): AgentDefinition[] {
  try {
    const parsed = AgentsJsonSchema().parse(agentsJson)
    return Object.entries(parsed)
      .map(([name, def]) => parseAgentFromJson(name, def, source))
      .filter((agent): agent is CustomAgentDefinition => agent !== null)
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    logForDebugging(`Error parsing agents from JSON: ${msg}`)
    logError(error)
    return []
  }
}

export function parseAgentFromMarkdown(
  filePath: string,
  baseDir: string,
  frontmatter: Record<string, unknown>,
  content: string,
  source: SettingSource,
): CustomAgentDefinition | null {
  try {
    const agentType = frontmatter['name']
    const rawDescription = frontmatter['description']

    if (!agentType || typeof agentType !== 'string') {
      return null
    }
    if (!rawDescription || typeof rawDescription !== 'string') {
      logForDebugging(
        `Agent file ${filePath} is missing required 'description' in frontmatter`,
      )
      return null
    }

    const whenToUse = rawDescription.replace(/\\n/g, '\n')
    const colorRaw = frontmatter['color']
    const color =
      typeof colorRaw === 'string' &&
      (AGENT_COLORS as readonly string[]).includes(colorRaw)
        ? (colorRaw as AgentColorName)
        : undefined

    const modelRaw = frontmatter['model']
    let model: string | undefined
    if (typeof modelRaw === 'string' && modelRaw.trim().length > 0) {
      const trimmed = modelRaw.trim()
      model = trimmed.toLowerCase() === 'inherit' ? 'inherit' : trimmed
    }

    const backgroundRaw = frontmatter['background']
    if (
      backgroundRaw !== undefined &&
      backgroundRaw !== 'true' &&
      backgroundRaw !== 'false' &&
      backgroundRaw !== true &&
      backgroundRaw !== false
    ) {
      logForDebugging(
        `Agent file ${filePath} has invalid background value '${String(backgroundRaw)}'.`,
      )
    }
    const background =
      backgroundRaw === 'true' || backgroundRaw === true ? true : undefined

    const validMemoryScopes: readonly AgentMemoryScope[] = [
      'user',
      'project',
      'local',
    ]
    const memoryRaw = frontmatter['memory']
    let memory: AgentMemoryScope | undefined
    if (typeof memoryRaw === 'string') {
      if ((validMemoryScopes as readonly string[]).includes(memoryRaw)) {
        memory = memoryRaw as AgentMemoryScope
      } else {
        logForDebugging(
          `Agent file ${filePath} has invalid memory value '${memoryRaw}'.`,
        )
      }
    }

    type IsolationMode = 'worktree' | 'remote'
    const validIsolationModes: readonly IsolationMode[] =
      process.env.USER_TYPE === 'ant' ? ['worktree', 'remote'] : ['worktree']
    const isolationRaw = frontmatter['isolation']
    let isolation: IsolationMode | undefined
    if (typeof isolationRaw === 'string') {
      if ((validIsolationModes as readonly string[]).includes(isolationRaw)) {
        isolation = isolationRaw as IsolationMode
      } else {
        logForDebugging(
          `Agent file ${filePath} has invalid isolation value '${isolationRaw}'.`,
        )
      }
    }

    const effortRaw = frontmatter['effort']
    const parsedEffort =
      effortRaw !== undefined && effortRaw !== null
        ? parseEffortValue(effortRaw as string | number)
        : undefined

    const permissionModeRaw = frontmatter['permissionMode']
    const isValidPermissionMode =
      typeof permissionModeRaw === 'string' &&
      (PERMISSION_MODES as readonly string[]).includes(permissionModeRaw)

    const maxTurnsRaw = frontmatter['maxTurns']
    const maxTurns = parsePositiveIntFromFrontmatter(maxTurnsRaw)

    const filename = basename(filePath, '.md')
    let tools = parseAgentToolsFromFrontmatter(frontmatter['tools'])

    if (isAutoMemoryEnabled() && memory && tools !== undefined) {
      const toolSet = new Set(tools)
      for (const reqTool of [
        FILE_WRITE_TOOL_NAME,
        FILE_EDIT_TOOL_NAME,
        FILE_READ_TOOL_NAME,
      ]) {
        if (!toolSet.has(reqTool)) {
          tools = [...tools, reqTool]
        }
      }
    }

    const disallowedToolsRaw = frontmatter['disallowedTools']
    const disallowedTools =
      disallowedToolsRaw !== undefined
        ? parseAgentToolsFromFrontmatter(disallowedToolsRaw)
        : undefined

    const skillsRaw = frontmatter['skills'] as
      | string
      | string[]
      | null
      | undefined
    const parsedSkills = parseSlashCommandToolsFromFrontmatter(skillsRaw)
    const skills = parsedSkills.length > 0 ? parsedSkills : undefined

    const initialPromptRaw = frontmatter['initialPrompt']
    const initialPrompt =
      typeof initialPromptRaw === 'string' && initialPromptRaw.trim()
        ? initialPromptRaw
        : undefined

    const mcpServersRaw = frontmatter['mcpServers']
    let mcpServers: AgentMcpServerSpec[] | undefined
    if (Array.isArray(mcpServersRaw)) {
      mcpServers = mcpServersRaw
        .map(item => {
          const result = AgentMcpServerSpecSchema().safeParse(item)
          if (result.success) {
            return result.data
          }
          logForDebugging(
            `Agent file ${filePath} has invalid mcpServers item: ${jsonStringify(item)}.`,
          )
          return null
        })
        .filter((item): item is AgentMcpServerSpec => item !== null)
    }

    const hooks = parseHooksFromFrontmatter(frontmatter, agentType)
    const systemPrompt = content.trim()

    return {
      baseDir,
      agentType,
      whenToUse,
      ...(tools !== undefined ? { tools } : {}),
      ...(disallowedTools !== undefined ? { disallowedTools } : {}),
      ...(skills !== undefined ? { skills } : {}),
      ...(initialPrompt !== undefined ? { initialPrompt } : {}),
      ...(mcpServers !== undefined && mcpServers.length > 0
        ? { mcpServers }
        : {}),
      ...(hooks !== undefined ? { hooks } : {}),
      getSystemPrompt: () => {
        if (isAutoMemoryEnabled() && memory) {
          return `${systemPrompt}\n\n${loadAgentMemoryPrompt(agentType, memory)}`
        }
        return systemPrompt
      },
      source,
      filename,
      ...(color ? { color } : {}),
      ...(model !== undefined ? { model } : {}),
      ...(parsedEffort !== undefined ? { effort: parsedEffort } : {}),
      ...(isValidPermissionMode
        ? { permissionMode: permissionModeRaw as PermissionMode }
        : {}),
      ...(maxTurns !== undefined ? { maxTurns } : {}),
      ...(background ? { background } : {}),
      ...(memory ? { memory } : {}),
      ...(isolation ? { isolation } : {}),
    }
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    logForDebugging(`Error parsing agent from ${filePath}: ${msg}`)
    logError(error)
    return null
  }
}
