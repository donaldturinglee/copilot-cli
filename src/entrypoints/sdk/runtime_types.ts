import type {
  CallToolResult,
  ToolAnnotations,
} from '@modelcontextprotocol/sdk/types.js'
import type { z } from 'zod/v4'
import type {
  AccountInfo,
  AgentDefinition,
  HookEvent,
  HookInput,
  HookJSONOutput,
  McpSdkServerConfig,
  McpServerConfigForProcessTransport,
  McpServerStatus,
  McpSetServersResult,
  ModelInfo,
  OutputFormat,
  PermissionMode,
  PermissionResult,
  PermissionUpdate,
  RewindFilesResult,
  SDKMessage,
  SDKResultMessage,
  SDKUserMessage,
  SdkBeta,
  SdkPluginConfig,
  SettingSource,
  SlashCommand,
  ThinkingConfig,
} from './core_types.js'

export type AnyZodRawShape = Record<string, z.ZodType>
export type InferShape<Shape extends AnyZodRawShape> = {
  [K in keyof Shape]: z.infer<Shape[K]>
}

export type SdkMcpToolDefinition<
  Schema extends AnyZodRawShape = AnyZodRawShape,
> = {
  name: string
  description: string
  inputSchema: Schema
  handler: (args: InferShape<Schema>, extra: unknown) => Promise<CallToolResult>
  annotations?: ToolAnnotations
  searchHint?: string
  alwaysLoad?: boolean
}

export type McpSdkServerConfigWithInstance = McpSdkServerConfig & {
  instance: unknown
}

export type CanUseTool = (
  toolName: string,
  input: Record<string, unknown>,
  options: {
    signal: AbortSignal
    suggestions?: PermissionUpdate[]
    blockedPath?: string
    decisionReason?: string
    toolUseID: string
    agentID?: string
  },
) => Promise<PermissionResult>

export type HookCallback = (
  input: HookInput,
  toolUseID: string | undefined,
  options: { signal: AbortSignal },
) => Promise<HookJSONOutput>

export type HookCallbackMatcher = {
  matcher?: string
  hooks: HookCallback[]
  timeout?: number
}

export type Options = {
  abortController?: AbortController
  additionalDirectories?: string[]
  agent?: string
  agents?: Record<string, AgentDefinition>
  allowDangerouslySkipPermissions?: boolean
  allowedTools?: string[]
  betas?: SdkBeta[]
  canUseTool?: CanUseTool
  continue?: boolean
  cwd?: string
  disallowedTools?: string[]
  effort?: 'low' | 'medium' | 'high' | 'max'
  enableFileCheckpointing?: boolean
  env?: Record<string, string | undefined>
  executable?: 'bun' | 'deno' | 'node'
  executableArgs?: string[]
  extraArgs?: Record<string, string | null>
  fallbackModel?: string
  forkSession?: boolean
  hooks?: Partial<Record<HookEvent, HookCallbackMatcher[]>>
  includePartialMessages?: boolean
  maxBudgetUsd?: number
  maxThinkingTokens?: number
  maxTurns?: number
  mcpServers?: Record<
    string,
    McpServerConfigForProcessTransport | McpSdkServerConfigWithInstance
  >
  model?: string
  outputFormat?: OutputFormat
  pathToClaudeCodeExecutable?: string
  permissionMode?: PermissionMode
  permissionPromptToolName?: string
  persistSession?: boolean
  plugins?: SdkPluginConfig[]
  promptSuggestions?: boolean
  resume?: string
  resumeSessionAt?: string
  settingSources?: SettingSource[]
  stderr?: (data: string) => void
  strictMcpConfig?: boolean
  systemPrompt?:
    | string
    | {
        type: 'preset'
        preset: 'claude_code'
        append?: string
      }
  thinking?: ThinkingConfig
  tools?: string[] | { type: 'preset'; preset: 'claude_code' }
}

export type InternalOptions = Options & {
  agentProgressSummaries?: boolean
}

export interface Query extends AsyncGenerator<SDKMessage, void> {
  interrupt(): Promise<void>
  setPermissionMode(mode: PermissionMode): Promise<void>
  setModel(model?: string): Promise<void>
  setMaxThinkingTokens(maxThinkingTokens: number | null): Promise<void>
  supportedCommands(): Promise<SlashCommand[]>
  supportedModels(): Promise<ModelInfo[]>
  mcpServerStatus(): Promise<McpServerStatus[]>
  accountInfo(): Promise<AccountInfo>
  rewindFiles(
    userMessageId: string,
    options?: { dryRun?: boolean },
  ): Promise<RewindFilesResult>
  setMcpServers(
    servers: Record<string, McpServerConfigForProcessTransport>,
  ): Promise<McpSetServersResult>
  streamInput(stream: AsyncIterable<SDKUserMessage>): Promise<void>
  stopTask(taskId: string): Promise<void>
  close(): void
}

export type InternalQuery = Query

export type SDKSessionOptions = {
  model: string
  cwd?: string
  permissionMode?: PermissionMode
  allowedTools?: string[]
  disallowedTools?: string[]
  env?: Record<string, string | undefined>
}

export interface SDKSession {
  readonly sessionId: string
  send(message: string | SDKUserMessage): Promise<void>
  stream(): AsyncGenerator<SDKMessage, void>
  close(): void
  [Symbol.asyncDispose](): Promise<void>
}

export type ListSessionsOptions = {
  dir?: string
  limit?: number
  offset?: number
}

export type GetSessionInfoOptions = {
  dir?: string
}

export type GetSessionMessagesOptions = {
  dir?: string
  limit?: number
  offset?: number
  includeSystemMessages?: boolean
}

export type SessionMutationOptions = {
  dir?: string
}

export type ForkSessionOptions = {
  dir?: string
  upToMessageId?: string
  title?: string
}

export type ForkSessionResult = {
  sessionId: string
}

export type SessionMessage = {
  type: 'user' | 'assistant' | 'system'
  uuid: string
  session_id: string
  message: unknown
  parent_tool_use_id: string | null
}
