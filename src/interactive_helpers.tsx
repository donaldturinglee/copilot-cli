import { basename } from 'path'
import { getAllCommands } from './commands.js'
import type { CommandRuntimeHooks } from './commands/session_commands.js'
import { QueryEngine } from './query_engine.js'
import type { QueryDeps } from './query/deps.js'
import type { AppState } from './state/app_state_store.js'
import type { AnyTool } from './tool.js'
import { assembleToolPool } from './tools.js'
import type { Command, LocalJsxCommandContext } from './types/command.js'
import type { CanUseToolFn, ThemeName } from './types/forward.js'
import type { BetaContentBlock } from './types/llm_ir.js'
import type { Message } from './types/message.js'
import { getCwd } from './utilities/cwd.js'
import { createFileStateCache } from './utilities/query_helpers.js'

function truncateInline(value: string, maxLen: number): string {
  const singleLine = value.replace(/\s+/g, ' ').trim()
  if (singleLine.length <= maxLen) return singleLine
  return `${singleLine.slice(0, Math.max(1, maxLen - 1))}…`
}

/**
 * Formats one or more `tool_use` content blocks into a concise single-line
 * label for the live REPL stage indicator (e.g. `Bash(bun test)` or
 * `Read(repl.tsx) + 2 more`).
 */
export function summarizeToolUseBlocks(
  blocks: readonly BetaContentBlock[],
): string | undefined {
  const toolBlocks = blocks.filter(
    (b): b is Extract<BetaContentBlock, { type: 'tool_use' }> =>
      b.type === 'tool_use',
  )
  if (toolBlocks.length === 0) return undefined

  const first = toolBlocks[0]!
  const input =
    first.input && typeof first.input === 'object'
      ? (first.input as Record<string, unknown>)
      : {}
  let primary = first.name
  if (
    (first.name === 'Bash' || first.name === 'PowerShell') &&
    typeof input.command === 'string' &&
    input.command.trim()
  ) {
    primary = `${first.name}(${truncateInline(input.command, 34)})`
  } else if (
    typeof input.file_path === 'string' &&
    input.file_path.trim()
  ) {
    primary = `${first.name}(${basename(input.file_path.trim())})`
  } else if (typeof input.path === 'string' && input.path.trim()) {
    primary = `${first.name}(${basename(input.path.trim())})`
  } else if (typeof input.pattern === 'string' && input.pattern.trim()) {
    primary = `${first.name}(${truncateInline(input.pattern, 26)})`
  } else if (typeof input.description === 'string' && input.description.trim()) {
    primary = `${first.name}(${truncateInline(input.description, 26)})`
  }

  if (toolBlocks.length === 1) return primary
  return `${primary} + ${toolBlocks.length - 1} more`
}

export function createInteractiveQueryEngine(params: {
  cwd?: string
  canUseTool: CanUseToolFn
  getAppState: () => AppState
  setAppState: (updater: (prev: AppState) => AppState) => void
  initialMessages?: Message[]
  userSpecifiedModel?: string
  commands?: Command[]
  deps?: QueryDeps
}): QueryEngine {
  const appState = params.getAppState()
  const tools = assembleToolPool(
    appState.toolPermissionContext,
    appState.mcp.tools as unknown as readonly AnyTool[],
  )
  return new QueryEngine({
    cwd: params.cwd ?? getCwd(),
    tools,
    commands: params.commands ?? getAllCommands(),
    mcpClients: appState.mcp.clients,
    canUseTool: params.canUseTool,
    getAppState: params.getAppState,
    setAppState: params.setAppState,
    initialMessages: params.initialMessages,
    userSpecifiedModel: params.userSpecifiedModel,
    includePartialMessages: true,
    isNonInteractiveSession: false,
    deps: params.deps,
  })
}

export function buildReplCommandContext(params: {
  messages: Message[]
  setMessages: (updater: (prev: Message[]) => Message[]) => void
  abortController: AbortController
  theme: ThemeName
  canUseTool?: CanUseToolFn
  runtime: CommandRuntimeHooks
  readFileState?: ReturnType<typeof createFileStateCache>
}): LocalJsxCommandContext {
  const ctx: LocalJsxCommandContext = {
    abortController: params.abortController,
    messages: params.messages,
    setMessages: params.setMessages,
    canUseTool: params.canUseTool,
    readFileState: params.readFileState ?? createFileStateCache(),
    options: {
      ideInstallationStatus: null,
      theme: params.theme,
    },
    onChangeApiKey: () => {},
    ...(params.runtime.onResumeSession
      ? { resume: params.runtime.onResumeSession }
      : {}),
    ...params.runtime,
  }
  return ctx
}
