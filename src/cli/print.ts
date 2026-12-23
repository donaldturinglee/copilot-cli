/**
 * Headless `-p` / `--print` and bidirectional Agent SDK control plane (`runHeadless`):
 * Supports `text`, `json`, and `stream-json` output formats, `--input-format=stream-json`
 * and `--sdk-url` (`StructuredIO` + `RemoteIO`), stdout JSON guard, single ordered
 * outbound `Stream<StdoutMessage>`, 1,000-entry `resolvedToolUseIds` deduplication,
 * 4 CLI->Host control requests (`can_use_tool`, `hook_callback`, `mcp_message`,
 * `elicitation`), and 18 Host->CLI control requests.
 */

import type { ContentBlockParam } from '@anthropic-ai/sdk/resources/messages.mjs'
import { randomUUID, type UUID } from 'crypto'
import { readFile, stat } from 'fs/promises'
import {
  getFlagSettingsInline,
  getInitJsonSchema,
  getSessionId,
  registerHookCallbacks,
  setFlagSettingsInline,
  setInitJsonSchema,
  setMainLoopModelOverride,
  setSdkBetas,
} from '../bootstrap/state.js'
import { clearCommandsCache, getCommands } from '../commands.js'
import { formatTotalCost, saveCurrentSessionCosts } from '../cost_tracker.js'
import type {
  AgentDefinition as SdkAgentDefinition,
  HookEvent,
  McpServerConfigForProcessTransport,
  McpServerStatus,
  ModelInfo,
  SDKControlInitializeRequest,
  SDKControlInitializeResponse,
  SDKControlMcpSetServersResponse,
  SDKControlReloadPluginsResponse,
  SDKControlRequest,
  SDKMessage,
  SDKUserMessageReplay,
  StdoutMessage,
} from '../entrypoints/sdk/control_types.js'
import type { RewindFilesResult } from '../entrypoints/sdk/core_types.js'
import {
  createCanUseTool,
  type CanUseToolFn,
} from '../hooks/tool_permission/use_can_use_tool.js'
import type { QueryDeps } from '../query/deps.js'
import { QueryEngine } from '../query_engine.js'
import { drainPendingExtraction } from '../services/extract_memories/extract_memories.js'
import type { SdkControlClientTransport } from '../services/mcp/sdk_control_transport.js'
import type {
  ConnectedMcpServer,
  McpServerConnection,
  ScopedMcpServerConfig,
} from '../services/mcp/types.js'
import {
  getDefaultAppState,
  type AppState,
} from '../state/app_state_store.js'
import { onChangeAppState } from '../state/on_change_app_state.js'
import { createStore } from '../state/store.js'
import { stopTask } from '../tasks/stop_task.js'
import type { AnyTool } from '../tool.js'
import { assembleToolPool } from '../tools.js'
import {
  getActiveAgentsFromList,
  getAgentDefinitionsWithOverrides,
  parseAgentFromJson,
  type AgentDefinition,
} from '../tools/agent_tool/load_agents_dir.js'
import type { Command } from '../types/command.js'
import type { HookCallbackMatcher } from '../types/hooks.js'
import type { Message } from '../types/message.js'
import type {
  PermissionMode,
  ToolPermissionContext,
} from '../types/permissions.js'
import { getAccountInformation } from '../utilities/auth.js'
import { hasConsoleBillingAccess } from '../utilities/billing.js'
import { notifyCommandLifecycle } from '../utilities/command_lifecycle.js'
import { loadConversationForResume } from '../utilities/conversation_recovery.js'
import { getCwd } from '../utilities/cwd.js'
import { parseEffortValue, resolveAppliedEffort } from '../utilities/effort.js'
import { isBareMode, isEnvTruthy } from '../utilities/env_utils.js'
import { errorMessage } from '../utilities/errors.js'
import { getFastModeState } from '../utilities/fast_mode.js'
import {
  createEmptyFileHistoryState,
  fileHistoryCanRestore,
  fileHistoryEnabled,
  fileHistoryGetDiffStats,
  fileHistoryRestoreStateFromLog,
  fileHistoryRewind,
  type FileHistoryState,
} from '../utilities/file_history.js'
import { gracefulShutdownSync } from '../utilities/graceful_shutdown.js'
import { logHeadlessProfilerTurn } from '../utilities/headless_profiler.js'
import {
  executeSessionEndHooks,
  executeSessionStartHooks,
} from '../utilities/hooks.js'
import { ensurePhase4HooksBootstrapped } from '../utilities/hooks/bootstrap_hooks.js'
import {
  dequeue,
  dequeueAllMatching,
  enqueue,
  hasCommandsInQueue,
} from '../utilities/message_queue_manager.js'
import type {
  SdkMessage,
  SdkResultMessage,
} from '../utilities/messages/mappers.js'
import {
  getDefaultMainLoopModel,
  getMainLoopModel,
  parseUserSpecifiedModel,
} from '../utilities/model/model.js'
import {
  getApiProvider,
  setApiBaseUrlOverride,
  setProviderOverride,
} from '../utilities/model/providers.js'
import { expandPath } from '../utilities/path.js'
import { isBypassPermissionsDisabled } from '../utilities/permissions/bypass_permissions_killswitch.js'
import { transitionPermissionMode } from '../utilities/permissions/permission_setup.js'
import { loadToolPermissionContextFromSettings } from '../utilities/permissions/permissions_loader.js'
import { writeToStdout } from '../utilities/process.js'
import { drainSdkEvents } from '../utilities/sdk_event_queue.js'
import { processResumedConversation } from '../utilities/session_restore.js'
import {
  notifySessionMetadataChanged,
  notifySessionStateChanged,
  setPermissionModeChangedListener,
  type RequiresActionDetails,
} from '../utilities/session_state.js'
import { flushSessionStorage } from '../utilities/session_storage.js'
import { parseSessionIdentifier } from '../utilities/session_url.js'
import { resetSettingsCache } from '../utilities/settings/settings_cache.js'
import {
  getInitialSettings,
  getSettingsWithSources,
} from '../utilities/settings/settings.js'
import { jsonStringify } from '../utilities/slow_operations.js'
import { installStreamJsonStdoutGuard } from '../utilities/stream_json_stdout_guard.js'
import { createStreamlinedTransformer } from '../utilities/streamlined_transform.js'
import type { ThinkingConfig } from '../utilities/thinking.js'
import { ndjsonSafeStringify } from './ndjson_safe_stringify.js'
import { RemoteIO } from './remote_io.js'
import { StructuredIO } from './structured_io.js'

export interface HeadlessRunOptions {
  outputFormat?: 'text' | 'json' | 'stream-json'
  inputFormat?: 'text' | 'stream-json'
  inputStream?: AsyncIterable<string>
  sdkUrl?: string
  permissionPromptToolName?: string
  verbose?: boolean
  provider?: string
  apiBaseUrl?: string
  model?: string
  fallbackModel?: string
  effort?: string
  thinking?: 'enabled' | 'adaptive' | 'disabled'
  maxThinkingTokens?: number
  maxTurns?: number
  maxBudgetUsd?: number
  taskBudget?: number
  systemPrompt?: string
  appendSystemPrompt?: string
  betas?: string[]
  addDir?: string[]
  permissionMode?: PermissionMode
  dangerouslySkipPermissions?: boolean
  allowDangerouslySkipPermissions?: boolean
  includePartialMessages?: boolean
  replayUserMessages?: boolean
  enableAuthStatus?: boolean
  streamlinedOutput?: boolean
  jsonSchema?: string | Record<string, unknown>
  tools?: string[]
  allowedTools?: string[]
  disallowedTools?: string[]
  mcpConfig?: string[]
  strictMcpConfig?: boolean
  continue?: boolean
  resume?: string | boolean
  forkSession?: boolean
  resumeSessionAt?: string
  rewindFiles?: string
  agent?: string
  /** Injectable test overrides */
  deps?: QueryDeps
  stdoutWriter?: (text: string) => void
  stderrWriter?: (text: string) => void
  skipExit?: boolean
  skipStdoutGuard?: boolean
}

const MAX_RECEIVED_UUIDS = 10_000

function splitToolListArg(
  values: readonly string[] | undefined,
): string[] | undefined {
  if (values === undefined) return undefined
  return values
    .flatMap(entry => entry.split(','))
    .map(token => token.trim())
    .filter(Boolean)
}

function parseJsonSchemaOption(
  raw: string | Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!raw) return undefined
  if (typeof raw === 'object') return raw
  const parsed: unknown = JSON.parse(raw)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('--json-schema must be a JSON object schema.')
  }
  return parsed as Record<string, unknown>
}

function resolveThinkingConfig(
  options: HeadlessRunOptions,
): ThinkingConfig | undefined {
  if (options.thinking === 'disabled') {
    return { type: 'disabled' }
  }
  if (options.thinking === 'adaptive') {
    return { type: 'adaptive' }
  }
  if (options.thinking === 'enabled') {
    return {
      type: 'enabled',
      budgetTokens: options.maxThinkingTokens ?? 10_000,
    }
  }
  if (options.maxThinkingTokens !== undefined) {
    return options.maxThinkingTokens > 0
      ? { type: 'enabled', budgetTokens: options.maxThinkingTokens }
      : { type: 'disabled' }
  }
  return undefined
}

async function handleRewindFilesControl(
  userMessageId: UUID,
  appState: AppState,
  setAppState: (updater: (prev: AppState) => AppState) => void,
  dryRun: boolean,
): Promise<RewindFilesResult> {
  if (!fileHistoryEnabled()) {
    return { canRewind: false, error: 'File rewinding is not enabled.' }
  }
  if (!fileHistoryCanRestore(appState.fileHistory, userMessageId)) {
    return {
      canRewind: false,
      error: 'No file checkpoint found for this message.',
    }
  }

  if (dryRun) {
    const diffStats = await fileHistoryGetDiffStats(
      appState.fileHistory,
      userMessageId,
    )
    return {
      canRewind: true,
      filesChanged: diffStats?.filesChanged,
      insertions: diffStats?.insertions,
      deletions: diffStats?.deletions,
    }
  }

  try {
    await fileHistoryRewind(
      updater =>
        setAppState(prev => ({
          ...prev,
          fileHistory: updater(prev.fileHistory),
        })),
      userMessageId,
    )
    return { canRewind: true }
  } catch (error) {
    return {
      canRewind: false,
      error: `Failed to rewind: ${errorMessage(error)}`,
    }
  }
}

function buildDefaultModelInfos(): ModelInfo[] {
  const defaultModel = getDefaultMainLoopModel()
  return [
    {
      value: 'default',
      displayName: `Default (${defaultModel})`,
      description: 'Recommended default model',
      supportsEffort: true,
      supportedEffortLevels: ['low', 'medium', 'high', 'max'],
      supportsAdaptiveThinking: true,
    },
    {
      value: 'sonnet',
      displayName: 'Claude Sonnet',
      description: 'Balanced speed and intelligence',
      supportsEffort: true,
      supportedEffortLevels: ['low', 'medium', 'high'],
      supportsAdaptiveThinking: true,
    },
    {
      value: 'opus',
      displayName: 'Claude Opus',
      description: 'Most capable model for complex reasoning',
      supportsEffort: true,
      supportedEffortLevels: ['low', 'medium', 'high', 'max'],
      supportsAdaptiveThinking: true,
    },
    {
      value: 'haiku',
      displayName: 'Claude Haiku',
      description: 'Fastest model for lightweight tasks',
    },
  ]
}

function formatMcpServerStatuses(
  clients: readonly McpServerConnection[],
): McpServerStatus[] {
  const seen = new Set<string>()
  const result: McpServerStatus[] = []
  for (const client of clients) {
    if (seen.has(client.name)) continue
    seen.add(client.name)
    result.push({
      name: client.name,
      status: client.type,
      ...(client.type === 'connected' && client.serverInfo
        ? { serverInfo: client.serverInfo }
        : {}),
      ...(client.type === 'failed' && 'error' in client && client.error
        ? { error: client.error }
        : {}),
    })
  }
  return result
}

/**
 * Executes a non-interactive headless prompt or bidirectional `stream-json` /
 * `--sdk-url` control session.
 */
export async function runHeadless(
  prompt: string,
  options: HeadlessRunOptions = {},
): Promise<{
  exitCode: number
  lastMessage?: SdkMessage
  messages: SdkMessage[]
}> {
  const writeOut = options.stdoutWriter ?? writeToStdout
  const writeErr =
    options.stderrWriter ?? ((text: string) => process.stderr.write(text))

  // Standalone `--rewind-files <userMessageUuid>` CLI flag
  if (options.rewindFiles) {
    const sourceId =
      typeof options.resume === 'string' ? options.resume : undefined
    const parsedId = sourceId ? parseSessionIdentifier(sourceId) : null
    const loaded = await loadConversationForResume(
      parsedId?.kind === 'session_id' ? parsedId.sessionId : sourceId,
      parsedId?.kind === 'jsonl_file' ? parsedId.path : undefined,
      { skipSessionStartHooks: true },
    )
    if (!loaded) {
      writeErr('Error: No session found to rewind files.\n')
      if (!options.skipExit) gracefulShutdownSync(1)
      return { exitCode: 1, messages: [] }
    }
    let restoredFileHistory: FileHistoryState = createEmptyFileHistoryState()
    if (loaded.log.fileHistorySnapshots?.length) {
      fileHistoryRestoreStateFromLog(loaded.log.fileHistorySnapshots, next => {
        restoredFileHistory = next
      })
    }
    await fileHistoryRewind(
      updater => {
        restoredFileHistory = updater(restoredFileHistory)
      },
      options.rewindFiles as UUID,
    )
    writeOut(`Restored files to checkpoint ${options.rewindFiles}\n`)
    await flushSessionStorage()
    if (!options.skipExit) gracefulShutdownSync(0)
    return { exitCode: 0, messages: [] }
  }

  const isBidirectionalStream =
    options.inputFormat === 'stream-json' ||
    Boolean(options.inputStream) ||
    Boolean(options.sdkUrl)

  if (!isBidirectionalStream && !prompt.trim()) {
    writeErr(
      'Error: Input must be provided either through stdin or as a prompt argument when using --print.\n',
    )
    if (!options.skipExit) {
      gracefulShutdownSync(1)
    }
    return { exitCode: 1, messages: [] }
  }

  if (options.betas && options.betas.length > 0) {
    setSdkBetas(options.betas)
  }
  if (options.provider) {
    setProviderOverride(options.provider)
  }
  if (options.apiBaseUrl) {
    setApiBaseUrlOverride(options.apiBaseUrl)
  }
  if (options.model) {
    setMainLoopModelOverride(options.model)
  }

  ensurePhase4HooksBootstrapped()

  const initialState = getDefaultAppState()
  const permissionMode: PermissionMode = options.dangerouslySkipPermissions
    ? 'bypassPermissions'
    : (options.permissionMode ?? initialState.toolPermissionContext.mode)
  const effortValue = options.effort
    ? parseEffortValue(options.effort)
    : initialState.effortValue

  const allowedCliRules = splitToolListArg(options.allowedTools)
  const disallowedCliRules = splitToolListArg(options.disallowedTools)
  const requestedTools = splitToolListArg(options.tools)
  const parsedJsonSchema = parseJsonSchemaOption(options.jsonSchema)

  const initialPermCtx: ToolPermissionContext =
    loadToolPermissionContextFromSettings({
      modeOverride: permissionMode,
      allowedCliRules,
      disallowedCliRules,
      additionalDirectories: options.addDir,
      shouldAvoidPermissionPrompts: !isBidirectionalStream,
      isBypassPermissionsModeAvailable: Boolean(
        options.dangerouslySkipPermissions ||
          options.allowDangerouslySkipPermissions,
      ),
    })

  let resumedMessages: Message[] | undefined
  let resumedFileHistory: FileHistoryState = initialState.fileHistory
  if (options.continue || options.resume) {
    const resumeArg =
      typeof options.resume === 'string' ? options.resume : undefined
    const parsed = resumeArg ? parseSessionIdentifier(resumeArg) : null
    const loaded = await loadConversationForResume(
      parsed?.kind === 'session_id' ? parsed.sessionId : resumeArg,
      parsed?.kind === 'jsonl_file' ? parsed.path : undefined,
    )
    if (loaded) {
      const processed = await processResumedConversation(
        loaded.log,
        loaded.messages,
        {
          forkSession: Boolean(options.forkSession),
          resumeSessionAt: options.resumeSessionAt,
        },
      )
      resumedMessages = processed.messages
      if (loaded.log.fileHistorySnapshots?.length) {
        fileHistoryRestoreStateFromLog(
          loaded.log.fileHistorySnapshots,
          next => {
            resumedFileHistory = next
          },
        )
      }
    }
  }

  const store = createStore<AppState>(
    {
      ...initialState,
      verbose: Boolean(options.verbose),
      effortValue,
      toolPermissionContext: initialPermCtx,
      fileHistory: resumedFileHistory,
    },
    onChangeAppState,
  )

  const skipExtensions =
    isBareMode() || isEnvTruthy(process.env.COPILOT_CLI_SIMPLE)

  let loadedCommands: Command[] = []
  let mcpTools: AnyTool[] = []
  let mcpCommands: Command[] = []
  let mcpClients: McpServerConnection[] = []

  if (!skipExtensions) {
    const [
      { initBundledSkills, getBundledSkillCommands },
      { getSkillDirCommands },
      { getPluginCommands },
      { loadPluginHooks },
    ] = await Promise.all([
      import('../skills/bundled/index.js'),
      import('../skills/load_skills_dir.js'),
      import('../utilities/plugins/load_plugin_commands.js'),
      import('../utilities/plugins/load_plugin_hooks.js'),
    ])
    initBundledSkills()
    await loadPluginHooks().catch(() => 0)
    const [diskSkills, pluginCmds] = await Promise.all([
      getSkillDirCommands(getCwd()).catch(() => [] as Command[]),
      getPluginCommands().catch(() => [] as Command[]),
    ])
    loadedCommands = [
      ...getBundledSkillCommands(),
      ...diskSkills,
      ...pluginCmds,
    ]
  }

  if (
    !skipExtensions ||
    (options.mcpConfig && options.mcpConfig.length > 0)
  ) {
    const { getAllMcpConfigs, parseMcpConfigsFromCli } = await import(
      '../services/mcp/config.js'
    )
    let targetConfigs: Record<string, ScopedMcpServerConfig> = {}
    if (options.strictMcpConfig) {
      if (options.mcpConfig && options.mcpConfig.length > 0) {
        const parsedCli = parseMcpConfigsFromCli(options.mcpConfig)
        targetConfigs = parsedCli.servers
      }
    } else {
      const baseConfigs = await getAllMcpConfigs({ includeClaudeAi: false })
      targetConfigs = { ...baseConfigs.servers }
      if (options.mcpConfig && options.mcpConfig.length > 0) {
        const parsedCli = parseMcpConfigsFromCli(options.mcpConfig)
        Object.assign(targetConfigs, parsedCli.servers)
      }
    }

    if (Object.keys(targetConfigs).length > 0) {
      const { getMcpToolsCommandsAndResources } = await import(
        '../services/mcp/client.js'
      )
      const mcpResult = await getMcpToolsCommandsAndResources(targetConfigs)
      mcpClients = mcpResult.clients
      mcpTools = mcpResult.tools
      mcpCommands = mcpResult.commands
      store.setState(prev => ({
        ...prev,
        mcp: {
          ...prev.mcp,
          clients: mcpClients as unknown as AppState['mcp']['clients'],
          tools: mcpTools as unknown as AppState['mcp']['tools'],
          commands: mcpCommands,
          resources:
            mcpResult.resources as unknown as AppState['mcp']['resources'],
        },
      }))
    }
  }

  let allCommands = [...loadedCommands, ...mcpCommands]
  const baseAssembledTools = assembleToolPool(
    store.getState().toolPermissionContext,
    mcpTools,
    {
      ...(requestedTools !== undefined
        ? { allowedToolNames: requestedTools }
        : {}),
    },
  )

  const sessionStartResult = await executeSessionStartHooks({
    source: 'startup',
    model: options.model,
    permissionMode: initialPermCtx.mode,
  })
  const sessionStartContext =
    sessionStartResult.additionalContexts.length > 0
      ? sessionStartResult.additionalContexts.join('\n\n')
      : undefined
  const effectiveAppendSystemPrompt =
    [options.appendSystemPrompt, sessionStartContext]
      .filter(Boolean)
      .join('\n\n') || undefined

  const outputFormat =
    options.outputFormat ?? (isBidirectionalStream ? 'stream-json' : 'text')

  if (isBidirectionalStream) {
    return runBidirectionalControlLoop({
      initialPrompt: prompt,
      options,
      outputFormat,
      store,
      initialMessages: resumedMessages,
      baseCommands: allCommands,
      baseTools: baseAssembledTools,
      initialMcpClients: mcpClients,
      parsedJsonSchema,
      effectiveAppendSystemPrompt,
      requestedTools,
      writeOut,
    })
  }

  const canUseTool = createCanUseTool()
  const isTextStreaming = outputFormat === 'text'

  const engine = new QueryEngine({
    cwd: getCwd(),
    tools: baseAssembledTools,
    commands: allCommands,
    mcpClients:
      mcpClients as unknown as readonly import('../types/forward.js').McpServerConnection[],
    canUseTool,
    getAppState: () => store.getState(),
    setAppState: updater => store.setState(updater),
    initialMessages: resumedMessages,
    customSystemPrompt: options.systemPrompt,
    appendSystemPrompt: effectiveAppendSystemPrompt,
    userSpecifiedModel: options.model,
    fallbackModel: options.fallbackModel,
    thinkingConfig: resolveThinkingConfig(options),
    maxTurns: options.maxTurns,
    maxBudgetUsd: options.maxBudgetUsd,
    taskBudget:
      options.taskBudget !== undefined
        ? { total: options.taskBudget }
        : undefined,
    jsonSchema: parsedJsonSchema,
    verbose: options.verbose,
    replayUserMessages: options.replayUserMessages,
    includePartialMessages:
      Boolean(options.includePartialMessages) || isTextStreaming,
    additionalDirectories: options.addDir,
    deps: options.deps,
  })

  const needsFullArray = outputFormat === 'json' && Boolean(options.verbose)
  const messages: SdkMessage[] = []
  let lastMessage: SdkMessage | undefined
  let streamedTextChars = 0
  let streamedEndsWithNewline = false

  if (
    outputFormat === 'stream-json' &&
    !options.stdoutWriter &&
    !options.skipStdoutGuard
  ) {
    installStreamJsonStdoutGuard()
  }

  const streamlinedTransform =
    outputFormat === 'stream-json' &&
    (options.streamlinedOutput ||
      isEnvTruthy(process.env.COPILOT_CLI_STREAMLINED_OUTPUT) ||
      isEnvTruthy(process.env.CLAUDE_CODE_STREAMLINED_OUTPUT))
      ? createStreamlinedTransformer()
      : null

  for await (const message of engine.submitMessage(prompt)) {
    if (outputFormat === 'stream-json') {
      if (
        message.type !== 'stream_event' ||
        Boolean(options.includePartialMessages)
      ) {
        if (streamlinedTransform) {
          const transformed = streamlinedTransform(
            message as unknown as StdoutMessage,
          )
          if (transformed) {
            writeOut(ndjsonSafeStringify(transformed) + '\n')
          }
        } else {
          writeOut(ndjsonSafeStringify(message) + '\n')
        }
      }
    } else if (
      isTextStreaming &&
      message.type === 'stream_event' &&
      message.event.type === 'content_block_delta' &&
      message.event.delta.type === 'text_delta'
    ) {
      const chunk = message.event.delta.text
      if (chunk.length > 0) {
        writeOut(chunk)
        streamedTextChars += chunk.length
        streamedEndsWithNewline = chunk.endsWith('\n')
      }
    }

    if (message.type !== 'stream_event') {
      if (needsFullArray) {
        messages.push(message)
      }
      lastMessage = message
    }
  }

  let exitCode = 0
  switch (outputFormat) {
    case 'json': {
      if (!lastMessage || lastMessage.type !== 'result') {
        throw new Error('No messages returned')
      }
      if (options.verbose) {
        writeOut(jsonStringify(messages) + '\n')
      } else {
        writeOut(jsonStringify(lastMessage) + '\n')
      }
      exitCode = lastMessage.is_error ? 1 : 0
      break
    }

    case 'stream-json': {
      exitCode =
        lastMessage?.type === 'result' && lastMessage.is_error ? 1 : 0
      break
    }

    case 'text':
    default: {
      if (!lastMessage || lastMessage.type !== 'result') {
        throw new Error('No messages returned')
      }
      const resultMsg = lastMessage as SdkResultMessage
      exitCode = resultMsg.is_error ? 1 : 0

      switch (resultMsg.subtype) {
        case 'success':
          if (streamedTextChars > 0) {
            if (!streamedEndsWithNewline) {
              writeOut('\n')
            }
          } else if (resultMsg.result.length > 0) {
            writeOut(
              resultMsg.result.endsWith('\n')
                ? resultMsg.result
                : resultMsg.result + '\n',
            )
          }
          break
        case 'error_during_execution':
          writeOut('Execution error\n')
          break
        case 'error_max_turns':
          writeOut(`Error: Reached max turns (${options.maxTurns ?? ''})\n`)
          break
        case 'error_max_budget_usd':
          writeOut(
            `Error: Exceeded USD budget (${options.maxBudgetUsd ?? ''})\n`,
          )
          break
        case 'error_max_structured_output_retries':
          writeOut(
            'Error: Failed to provide valid structured output after maximum retries\n',
          )
          break
        default:
          break
      }

      if (options.verbose || hasConsoleBillingAccess()) {
        writeErr('\n' + formatTotalCost() + '\n')
      }
      break
    }
  }

  await executeSessionEndHooks({
    reason: exitCode === 0 ? 'other' : 'error',
    permissionMode: store.getState().toolPermissionContext.mode,
  })

  logHeadlessProfilerTurn()
  saveCurrentSessionCosts()
  await drainPendingExtraction()
  if (mcpClients.length > 0) {
    const { cleanupAllMcpClients } = await import('../services/mcp/client.js')
    await cleanupAllMcpClients().catch(() => {})
  }
  await flushSessionStorage()

  if (!options.skipExit) {
    gracefulShutdownSync(exitCode)
  }

  return { exitCode, lastMessage, messages }
}

async function createStdinLineAsyncIterable(): Promise<AsyncIterable<string>> {
  return {
    async *[Symbol.asyncIterator]() {
      for await (const chunk of process.stdin) {
        yield typeof chunk === 'string'
          ? chunk
          : Buffer.from(chunk).toString('utf8')
      }
    },
  }
}

async function runBidirectionalControlLoop(params: {
  initialPrompt: string
  options: HeadlessRunOptions
  outputFormat: 'text' | 'json' | 'stream-json'
  store: ReturnType<typeof createStore<AppState>>
  initialMessages: Message[] | undefined
  baseCommands: Command[]
  baseTools: AnyTool[]
  initialMcpClients: McpServerConnection[]
  parsedJsonSchema: Record<string, unknown> | undefined
  effectiveAppendSystemPrompt: string | undefined
  requestedTools: string[] | undefined
  writeOut: (text: string) => void
}): Promise<{
  exitCode: number
  lastMessage?: SdkMessage
  messages: SdkMessage[]
}> {
  const { options, outputFormat, store, writeOut } = params

  if (
    outputFormat === 'stream-json' &&
    !options.stdoutWriter &&
    !options.skipStdoutGuard
  ) {
    installStreamJsonStdoutGuard()
  }

  const inputSource =
    options.inputStream ?? (await createStdinLineAsyncIterable())

  const structuredIO: StructuredIO = options.sdkUrl
    ? new RemoteIO(options.sdkUrl, options.inputStream, options.replayUserMessages)
    : new StructuredIO(inputSource, {
        replayUserMessages: options.replayUserMessages,
        stdoutWriter: writeOut,
      })

  if (params.initialPrompt.trim()) {
    structuredIO.prependUserMessage(params.initialPrompt.trim())
  }

  const output = structuredIO.outbound
  const onPermissionPrompt = (details: RequiresActionDetails) => {
    notifySessionStateChanged('requires_action', details)
  }

  const effectivePermissionTool =
    options.sdkUrl ||
    options.permissionPromptToolName === 'stdio' ||
    options.inputFormat === 'stream-json' ||
    Boolean(options.inputStream)
      ? 'stdio'
      : options.permissionPromptToolName

  const canUseTool: CanUseToolFn =
    effectivePermissionTool === 'stdio'
      ? structuredIO.createCanUseTool(onPermissionPrompt)
      : createCanUseTool()

  let currentCommands = [...params.baseCommands]
  const loadedAgentDefs = await getAgentDefinitionsWithOverrides(getCwd())
  let currentAgents: AgentDefinition[] = [...loadedAgentDefs.activeAgents]
  const sdkMcpConfigs: Record<string, ScopedMcpServerConfig> = {}
  let sdkClients: McpServerConnection[] = []
  let sdkTransports = new Map<string, SdkControlClientTransport>()
  let sdkTools: AnyTool[] = []
  let sdkMcpUpdatePromise: Promise<void> | null = null
  let dynamicClients: McpServerConnection[] = [
    ...params.initialMcpClients,
  ]
  let dynamicTools: AnyTool[] = []

  const rebuildTools = (): AnyTool[] => {
    const appState = store.getState()
    const mergedMcp = [
      ...(appState.mcp.tools as unknown as AnyTool[]),
      ...sdkTools,
      ...dynamicTools,
    ]
    const seen = new Set<string>()
    const dedupedMcp: AnyTool[] = []
    for (const t of mergedMcp) {
      if (!seen.has(t.name)) {
        seen.add(t.name)
        dedupedMcp.push(t)
      }
    }
    return assembleToolPool(appState.toolPermissionContext, dedupedMcp, {
      ...(params.requestedTools !== undefined
        ? { allowedToolNames: params.requestedTools }
        : {}),
    })
  }

  const getAllMcpClients = (): McpServerConnection[] => [
    ...(store.getState().mcp.clients as unknown as McpServerConnection[]),
    ...sdkClients,
    ...dynamicClients,
  ]

  const engine = new QueryEngine({
    cwd: getCwd(),
    tools: rebuildTools(),
    commands: currentCommands,
    mcpClients:
      getAllMcpClients() as unknown as readonly import('../types/forward.js').McpServerConnection[],
    agents: currentAgents,
    canUseTool,
    getAppState: () => store.getState(),
    setAppState: updater => store.setState(updater),
    initialMessages: params.initialMessages,
    customSystemPrompt: options.systemPrompt,
    appendSystemPrompt: params.effectiveAppendSystemPrompt,
    userSpecifiedModel: options.model,
    fallbackModel: options.fallbackModel,
    thinkingConfig: resolveThinkingConfig(options),
    maxTurns: options.maxTurns,
    maxBudgetUsd: options.maxBudgetUsd,
    taskBudget:
      options.taskBudget !== undefined
        ? { total: options.taskBudget }
        : undefined,
    jsonSchema: params.parsedJsonSchema,
    verbose: options.verbose,
    replayUserMessages: options.replayUserMessages,
    includePartialMessages: Boolean(options.includePartialMessages),
    additionalDirectories: options.addDir,
    deps: options.deps,
  })

  setPermissionModeChangedListener(newMode => {
    if (
      newMode === 'default' ||
      newMode === 'acceptEdits' ||
      newMode === 'bypassPermissions' ||
      newMode === 'plan' ||
      newMode === 'dontAsk' ||
      newMode === 'auto'
    ) {
      output.enqueue({
        type: 'system',
        subtype: 'status',
        status: null,
        permissionMode: newMode,
        uuid: randomUUID(),
        session_id: getSessionId(),
      })
    }
  })

  const updateSdkMcp = async (): Promise<void> => {
    const serverNames = Object.keys(sdkMcpConfigs)
    if (serverNames.length === 0 && sdkClients.length === 0) {
      return
    }
    const { setupSdkMcpClients, fetchToolsForClient } = await import(
      '../services/mcp/client.js'
    )
    for (const old of sdkClients) {
      if (!(old.name in sdkMcpConfigs) && old.type === 'connected') {
        await old.cleanup().catch(() => {})
      }
    }
    const setupRes = await setupSdkMcpClients(
      sdkMcpConfigs,
      (serverName, message) => structuredIO.sendMcpMessage(serverName, message),
    )
    sdkClients = setupRes.clients
    sdkTransports = setupRes.transports

    const fetchedTools: AnyTool[] = []
    for (const client of sdkClients) {
      if (client.type === 'connected') {
        const clientTools = await fetchToolsForClient(
          client as ConnectedMcpServer,
        ).catch(() => [] as AnyTool[])
        fetchedTools.push(...clientTools)
      }
    }
    sdkTools = fetchedTools
    engine.setTools(rebuildTools())
    engine.setMcpClients(
      getAllMcpClients() as unknown as readonly import('../types/forward.js').McpServerConnection[],
    )
  }

  const applyMcpServerChanges = async (
    servers: Record<string, McpServerConfigForProcessTransport>,
  ): Promise<{
    response: SDKControlMcpSetServersResponse
    sdkServersChanged: boolean
  }> => {
    const added: string[] = []
    const removed: string[] = []
    const errors: Record<string, string> = {}
    let sdkServersChanged = false

    const nextSdkNames = new Set<string>()
    const nextNonSdkConfigs: Record<string, ScopedMcpServerConfig> = {}

    for (const [name, cfg] of Object.entries(servers)) {
      if (cfg.type === 'sdk') {
        nextSdkNames.add(name)
        if (!(name in sdkMcpConfigs)) {
          added.push(name)
          sdkServersChanged = true
        }
        sdkMcpConfigs[name] = {
          type: 'sdk',
          name: cfg.name,
          scope: 'dynamic',
        }
      } else {
        const scoped: ScopedMcpServerConfig = {
          ...(cfg.type === 'sse'
            ? { type: 'sse' as const, url: cfg.url, headers: cfg.headers }
            : cfg.type === 'http'
              ? { type: 'http' as const, url: cfg.url, headers: cfg.headers }
              : {
                  type: 'stdio' as const,
                  command: cfg.command,
                  args: cfg.args ?? [],
                  env: cfg.env,
                }),
          scope: 'dynamic',
        }
        nextNonSdkConfigs[name] = scoped
      }
    }

    for (const existingSdk of Object.keys(sdkMcpConfigs)) {
      if (!nextSdkNames.has(existingSdk)) {
        delete sdkMcpConfigs[existingSdk]
        removed.push(existingSdk)
        sdkServersChanged = true
      }
    }

    for (const oldDyn of dynamicClients) {
      if (!(oldDyn.name in nextNonSdkConfigs)) {
        removed.push(oldDyn.name)
        if (oldDyn.type === 'connected') {
          await oldDyn.cleanup().catch(() => {})
        }
      }
    }

    if (Object.keys(nextNonSdkConfigs).length > 0) {
      const { getMcpToolsCommandsAndResources } = await import(
        '../services/mcp/client.js'
      )
      const res = await getMcpToolsCommandsAndResources(nextNonSdkConfigs)
      dynamicClients = res.clients
      dynamicTools = res.tools
      for (const c of res.clients) {
        if (c.type === 'failed') {
          errors[c.name] = c.error ?? 'Connection failed'
        } else {
          added.push(c.name)
        }
      }
    } else {
      dynamicClients = []
      dynamicTools = []
    }

    engine.setTools(rebuildTools())
    engine.setMcpClients(
      getAllMcpClients() as unknown as readonly import('../types/forward.js').McpServerConnection[],
    )
    return { response: { added, removed, errors }, sdkServersChanged }
  }

  let running = false
  let inputClosed = false
  const receivedUuids = new Set<string>()
  const receivedUuidOrder: string[] = []

  const trackUuid = (uuid: string): boolean => {
    if (receivedUuids.has(uuid)) return false
    receivedUuids.add(uuid)
    receivedUuidOrder.push(uuid)
    if (receivedUuidOrder.length > MAX_RECEIVED_UUIDS) {
      const evicted = receivedUuidOrder.shift()
      if (evicted) receivedUuids.delete(evicted)
    }
    return true
  }

  const flushQueuedSdkEvents = (): void => {
    for (const ev of drainSdkEvents()) {
      output.enqueue(ev as unknown as StdoutMessage)
    }
  }

  const runQueue = async (): Promise<void> => {
    if (running) return
    running = true
    notifySessionStateChanged('running')
    flushQueuedSdkEvents()
    try {
      while (hasCommandsInQueue()) {
        const nextCmd = dequeue()
        if (!nextCmd) break
        const cmdUuid = nextCmd.uuid as UUID | undefined
        if (cmdUuid) {
          notifyCommandLifecycle(cmdUuid, 'started')
        }
        engine.setTools(rebuildTools())
        engine.setCommands(currentCommands)
        engine.setMcpClients(
          getAllMcpClients() as unknown as readonly import('../types/forward.js').McpServerConnection[],
        )

        const promptVal = nextCmd.value as string | ContentBlockParam[]
        for await (const sdkMsg of engine.submitMessage(promptVal, {
          uuid: cmdUuid,
          ...(nextCmd.isMeta ? { isMeta: true } : {}),
        })) {
          flushQueuedSdkEvents()
          output.enqueue(sdkMsg as unknown as StdoutMessage)
        }

        if (cmdUuid) {
          notifyCommandLifecycle(cmdUuid, 'completed')
        }
        await structuredIO.flushInternalEvents()
      }
    } finally {
      running = false
      notifySessionStateChanged('idle')
      flushQueuedSdkEvents()
      if (inputClosed && !hasCommandsInQueue()) {
        setPermissionModeChangedListener(null)
        output.done()
      }
    }
  }

  const sendSuccess = (
    req: SDKControlRequest,
    response?: Record<string, unknown>,
  ): void => {
    output.enqueue({
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: req.request_id,
        response,
      },
    })
  }

  const sendError = (req: SDKControlRequest, error: string): void => {
    output.enqueue({
      type: 'control_response',
      response: {
        subtype: 'error',
        request_id: req.request_id,
        error,
        pending_permission_requests:
          structuredIO.getPendingPermissionRequests(),
      },
    })
  }

  // Concurrent stdin control/user reader IIFE
  void (async () => {
    let initialized = false
    for await (const message of structuredIO.structuredInput) {
      const msgUuid =
        'uuid' in message && typeof message.uuid === 'string'
          ? message.uuid
          : undefined
      if (
        msgUuid &&
        message.type !== 'user' &&
        message.type !== 'control_response'
      ) {
        notifyCommandLifecycle(msgUuid, 'completed')
      }

      if (message.type === 'control_request') {
        const req = message.request
        switch (req.subtype) {
          case 'initialize': {
            if (initialized) {
              sendError(message, 'Already initialized')
              break
            }
            if (req.sdkMcpServers?.length) {
              for (const serverName of req.sdkMcpServers) {
                sdkMcpConfigs[serverName] = {
                  type: 'sdk',
                  name: serverName,
                  scope: 'dynamic',
                }
              }
            }
            if (req.systemPrompt !== undefined || req.appendSystemPrompt !== undefined) {
              engine.setSystemPrompts(req.systemPrompt, req.appendSystemPrompt)
            }
            if (req.jsonSchema) {
              setInitJsonSchema(req.jsonSchema)
              engine.setJsonSchema(req.jsonSchema)
            }
            if (req.agents) {
              const parsedCustom: AgentDefinition[] = []
              for (const [name, def] of Object.entries(
                req.agents as Record<string, SdkAgentDefinition>,
              )) {
                const parsed = parseAgentFromJson(name, def, 'flagSettings')
                if (parsed) parsedCustom.push(parsed)
              }
              currentAgents = getActiveAgentsFromList([
                ...currentAgents,
                ...parsedCustom,
              ])
            }
            if (req.hooks) {
              const hooksMap: Partial<Record<HookEvent, HookCallbackMatcher[]>> =
                {}
              for (const [event, matchers] of Object.entries(req.hooks)) {
                hooksMap[event as HookEvent] = matchers.map(m => ({
                  matcher: m.matcher,
                  hooks: m.hookCallbackIds.map(id =>
                    structuredIO.createHookCallback(id, m.timeout),
                  ),
                }))
              }
              registerHookCallbacks(
                hooksMap as Parameters<typeof registerHookCallbacks>[0],
              )
            }
            if (req.promptSuggestions) {
              store.setState(prev => ({
                ...prev,
                promptSuggestionEnabled: true,
              }))
            }

            const accountInfo = getAccountInformation()
            const settings = getInitialSettings()
            const initResponse: SDKControlInitializeResponse = {
              commands: currentCommands
                .filter(c => c.userInvocable !== false)
                .map(c => ({
                  name: c.name,
                  description: c.description,
                  argumentHint: c.argumentHint ?? '',
                })),
              agents: currentAgents.map(a => ({
                name: a.agentType,
                description: a.whenToUse,
                ...(a.model && a.model !== 'inherit' ? { model: a.model } : {}),
              })),
              output_style: settings.outputStyle ?? 'default',
              available_output_styles: ['default', 'explanatory', 'learning'],
              models: buildDefaultModelInfos(),
              account: {
                email: accountInfo.email,
                organization: accountInfo.organization,
                subscriptionType: accountInfo.subscription,
                tokenSource: accountInfo.tokenSource,
                apiKeySource: accountInfo.apiKeySource,
                apiProvider: getApiProvider(),
              },
              pid: process.pid,
              fast_mode_state: getFastModeState(
                getMainLoopModel(),
                store.getState().fastMode,
              ),
            }
            initialized = true
            sendSuccess(message, initResponse as unknown as Record<string, unknown>)

            if (Object.keys(sdkMcpConfigs).length > 0) {
              sdkMcpUpdatePromise = updateSdkMcp().finally(() => {
                sdkMcpUpdatePromise = null
              })
            }
            if (hasCommandsInQueue()) {
              void runQueue()
            }
            break
          }

          case 'interrupt': {
            engine.interrupt()
            sendSuccess(message)
            break
          }

          case 'end_session': {
            engine.interrupt()
            sendSuccess(message)
            inputClosed = true
            if (!running) {
              setPermissionModeChangedListener(null)
              output.done()
            }
            return
          }

          case 'set_permission_mode': {
            const currentPerm = store.getState().toolPermissionContext
            if (req.mode === 'bypassPermissions') {
              if (isBypassPermissionsDisabled()) {
                sendError(
                  message,
                  'Cannot set permission mode to bypassPermissions because it is disabled by settings or configuration',
                )
                break
              }
              if (!currentPerm.isBypassPermissionsModeAvailable) {
                sendError(
                  message,
                  'Cannot set permission mode to bypassPermissions because the session was not launched with --dangerously-skip-permissions',
                )
                break
              }
            }
            store.setState(prev => ({
              ...prev,
              toolPermissionContext: transitionPermissionMode(
                prev.toolPermissionContext,
                req.mode,
              ),
              ...(req.ultraplan !== undefined
                ? { isUltraplanMode: req.ultraplan }
                : {}),
            }))
            sendSuccess(message)
            break
          }

          case 'set_model': {
            const requested = req.model ?? 'default'
            const resolved =
              requested === 'default'
                ? getDefaultMainLoopModel()
                : parseUserSpecifiedModel(requested)
            setMainLoopModelOverride(resolved)
            engine.setModel(resolved)
            notifySessionMetadataChanged({ model: resolved })
            sendSuccess(message)
            break
          }

          case 'set_max_thinking_tokens': {
            if (req.max_thinking_tokens === null) {
              engine.setThinkingConfig(undefined)
            } else if (req.max_thinking_tokens === 0) {
              engine.setThinkingConfig({ type: 'disabled' })
            } else {
              engine.setThinkingConfig({
                type: 'enabled',
                budgetTokens: req.max_thinking_tokens,
              })
            }
            sendSuccess(message)
            break
          }

          case 'mcp_status': {
            sendSuccess(message, {
              mcpServers: formatMcpServerStatuses(getAllMcpClients()),
            })
            break
          }

          case 'get_context_usage': {
            const model = getMainLoopModel()
            const currentTools = rebuildTools()
            sendSuccess(message, {
              categories: [
                {
                  name: 'Tools',
                  tokens: currentTools.length * 120,
                  color: 'blue',
                },
                {
                  name: 'Messages',
                  tokens: engine.getMessages().length * 100,
                  color: 'green',
                },
              ],
              totalTokens:
                currentTools.length * 120 + engine.getMessages().length * 100,
              maxTokens: 200_000,
              rawMaxTokens: 200_000,
              percentage: 1,
              gridRows: [],
              model,
              memoryFiles: [],
              mcpTools: [...sdkTools, ...dynamicTools].map(t => ({
                name: t.name,
                serverName: t.name.split('__')[1] ?? 'mcp',
                tokens: 120,
                isLoaded: true,
              })),
              agents: currentAgents.map(a => ({
                agentType: a.agentType,
                source: a.source,
                tokens: 80,
              })),
              isAutoCompactEnabled: true,
              apiUsage: null,
            })
            break
          }

          case 'mcp_message': {
            const transport = sdkTransports.get(req.server_name)
            if (transport) {
              transport.deliverMessage(req.message)
            }
            sendSuccess(message)
            break
          }

          case 'mcp_set_servers': {
            const { response, sdkServersChanged } = await applyMcpServerChanges(
              req.servers,
            )
            sendSuccess(message, response)
            if (sdkServersChanged) {
              void updateSdkMcp()
            }
            break
          }

          case 'mcp_reconnect': {
            const { getMcpConfigByName } = await import(
              '../services/mcp/config.js'
            )
            const { reconnectMcpServerImpl } = await import(
              '../services/mcp/client.js'
            )
            const cfg =
              getMcpConfigByName(req.serverName) ??
              getAllMcpClients().find(c => c.name === req.serverName)?.config ??
              null
            if (!cfg) {
              sendError(message, `Server not found: ${req.serverName}`)
              break
            }
            const res = await reconnectMcpServerImpl(req.serverName, cfg)
            dynamicClients = [
              ...dynamicClients.filter(c => c.name !== req.serverName),
              res.client,
            ]
            dynamicTools = [
              ...dynamicTools.filter(
                t => !t.name.startsWith(`mcp__${req.serverName}__`),
              ),
              ...res.tools,
            ]
            engine.setTools(rebuildTools())
            engine.setMcpClients(
              getAllMcpClients() as unknown as readonly import('../types/forward.js').McpServerConnection[],
            )
            if (res.client.type === 'connected') {
              sendSuccess(message)
            } else {
              sendError(
                message,
                res.client.type === 'failed'
                  ? (res.client.error ?? 'Connection failed')
                  : `Server status: ${res.client.type}`,
              )
            }
            break
          }

          case 'mcp_toggle': {
            const { getMcpConfigByName, setMcpServerEnabled } = await import(
              '../services/mcp/config.js'
            )
            const { clearServerCache, reconnectMcpServerImpl } = await import(
              '../services/mcp/client.js'
            )
            const cfg =
              getMcpConfigByName(req.serverName) ??
              getAllMcpClients().find(c => c.name === req.serverName)?.config ??
              null
            if (!cfg) {
              sendError(message, `Server not found: ${req.serverName}`)
              break
            }
            setMcpServerEnabled(req.serverName, req.enabled)
            if (!req.enabled) {
              clearServerCache(req.serverName, cfg)
              dynamicClients = dynamicClients.map(c =>
                c.name === req.serverName
                  ? { name: req.serverName, type: 'disabled' as const, config: cfg }
                  : c,
              )
              dynamicTools = dynamicTools.filter(
                t => !t.name.startsWith(`mcp__${req.serverName}__`),
              )
              engine.setTools(rebuildTools())
              sendSuccess(message)
            } else {
              const res = await reconnectMcpServerImpl(req.serverName, cfg)
              dynamicClients = [
                ...dynamicClients.filter(c => c.name !== req.serverName),
                res.client,
              ]
              dynamicTools = [
                ...dynamicTools.filter(
                  t => !t.name.startsWith(`mcp__${req.serverName}__`),
                ),
                ...res.tools,
              ]
              engine.setTools(rebuildTools())
              if (res.client.type === 'connected') {
                sendSuccess(message)
              } else {
                sendError(
                  message,
                  res.client.type === 'failed'
                    ? (res.client.error ?? 'Connection failed')
                    : `Server status: ${res.client.type}`,
                )
              }
            }
            break
          }

          case 'rewind_files': {
            const res = await handleRewindFilesControl(
              req.user_message_id as UUID,
              store.getState(),
              updater => store.setState(updater),
              req.dry_run ?? false,
            )
            if (res.canRewind || req.dry_run) {
              sendSuccess(message, res as unknown as Record<string, unknown>)
            } else {
              sendError(message, res.error ?? 'Unexpected error')
            }
            break
          }

          case 'cancel_async_message': {
            const removed = dequeueAllMatching(
              cmd => cmd.uuid === req.message_uuid,
            )
            sendSuccess(message, { cancelled: removed.length > 0 })
            break
          }

          case 'seed_read_state': {
            try {
              const normalizedPath = expandPath(req.path)
              const diskMtime = Math.floor(
                (await stat(normalizedPath)).mtimeMs,
              )
              if (diskMtime <= req.mtime) {
                const raw = await readFile(normalizedPath, 'utf-8')
                const content = (
                  raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw
                ).replaceAll('\r\n', '\n')
                engine.getReadFileState().set(normalizedPath, {
                  content,
                  timestamp: diskMtime,
                  offset: undefined,
                  limit: undefined,
                })
              }
            } catch {
              // Ignore missing files; still acknowledge request
            }
            sendSuccess(message)
            break
          }

          case 'reload_plugins': {
            clearCommandsCache()
            const [freshCmds, freshAgentDefs] = await Promise.all([
              getCommands(getCwd()).catch(() => currentCommands),
              getAgentDefinitionsWithOverrides(getCwd()).catch(
                () => loadedAgentDefs,
              ),
            ])
            currentCommands = freshCmds
            currentAgents = [...freshAgentDefs.activeAgents]
            engine.setCommands(currentCommands)
            const reloadResp: SDKControlReloadPluginsResponse = {
              commands: currentCommands
                .filter(c => c.userInvocable !== false)
                .map(c => ({
                  name: c.name,
                  description: c.description,
                  argumentHint: c.argumentHint ?? '',
                })),
              agents: currentAgents.map(a => ({
                name: a.agentType,
                description: a.whenToUse,
                ...(a.model && a.model !== 'inherit' ? { model: a.model } : {}),
              })),
              plugins: store.getState().plugins.enabled.map(p => ({
                name: p.name,
                path: p.path ?? '',
                source: p.source,
              })),
              mcpServers: formatMcpServerStatuses(getAllMcpClients()),
              error_count: store.getState().plugins.errors.length,
            }
            sendSuccess(
              message,
              reloadResp as unknown as Record<string, unknown>,
            )
            break
          }

          case 'stop_task': {
            try {
              await stopTask(req.task_id, {
                getAppState: () => store.getState(),
                setAppState: updater => store.setState(updater),
              })
              sendSuccess(message, {})
            } catch (error) {
              sendError(message, errorMessage(error))
            }
            break
          }

          case 'apply_flag_settings': {
            const prevModel = getMainLoopModel()
            const existing = getFlagSettingsInline() ?? {}
            const merged: Record<string, unknown> = {
              ...existing,
              ...req.settings,
            }
            for (const key of Object.keys(merged)) {
              if (merged[key] === null) {
                delete merged[key]
              }
            }
            setFlagSettingsInline(merged)
            resetSettingsCache()

            if ('model' in req.settings) {
              if (req.settings.model != null) {
                const nextM = String(req.settings.model)
                setMainLoopModelOverride(nextM)
                engine.setModel(nextM)
              } else {
                setMainLoopModelOverride(undefined)
              }
            }
            const newModel = getMainLoopModel()
            if (newModel !== prevModel) {
              notifySessionMetadataChanged({ model: newModel })
            }
            sendSuccess(message)
            break
          }

          case 'get_settings': {
            const model = getMainLoopModel()
            const appliedEffort = resolveAppliedEffort(
              model,
              store.getState().effortValue,
            )
            const withSources = getSettingsWithSources()
            sendSuccess(message, {
              effective: withSources.effective as Record<string, unknown>,
              sources: withSources.sources as Array<{
                source: string
                settings: Record<string, unknown>
              }>,
              applied: {
                model,
                effort:
                  typeof appliedEffort === 'string' ? appliedEffort : null,
              },
            })
            break
          }

          default: {
            sendError(
              message,
              `Unsupported control request subtype: ${(req as { subtype: string }).subtype}`,
            )
            break
          }
        }
        continue
      }

      if (message.type === 'control_response') {
        if (options.replayUserMessages) {
          output.enqueue(message)
        }
        continue
      }

      if (
        message.type === 'keep_alive' ||
        message.type === 'update_environment_variables'
      ) {
        continue
      }

      if (message.type !== 'user') {
        continue
      }

      initialized = true

      if (message.uuid && !trackUuid(String(message.uuid))) {
        if (options.replayUserMessages) {
          output.enqueue({
            type: 'user',
            message: message.message,
            session_id: getSessionId(),
            parent_tool_use_id: null,
            uuid: String(message.uuid),
            timestamp: message.timestamp,
            isReplay: true,
          } satisfies SDKUserMessageReplay)
        }
        continue
      }

      if (sdkMcpUpdatePromise) {
        await sdkMcpUpdatePromise
      } else if (Object.keys(sdkMcpConfigs).length > 0 && sdkClients.length === 0) {
        await updateSdkMcp()
      }

      enqueue({
        mode: 'prompt',
        value: message.message.content,
        uuid: (message.uuid ? String(message.uuid) : randomUUID()) as import('crypto').UUID,
        priority: message.priority,
      })
      void runQueue()
    }

    inputClosed = true
    if (!running && !hasCommandsInQueue()) {
      setPermissionModeChangedListener(null)
      output.done()
    }
  })()

  const streamlinedTransform =
    outputFormat === 'stream-json' &&
    (options.streamlinedOutput ||
      isEnvTruthy(process.env.COPILOT_CLI_STREAMLINED_OUTPUT) ||
      isEnvTruthy(process.env.CLAUDE_CODE_STREAMLINED_OUTPUT))
      ? createStreamlinedTransformer()
      : null

  const collectedMessages: SdkMessage[] = []
  let lastResultMessage: SdkMessage | undefined

  // Single ordered outbound writer draining `structuredIO.outbound`
  for await (const outMsg of output) {
    if (streamlinedTransform) {
      const transformed = streamlinedTransform(outMsg)
      if (transformed) {
        await structuredIO.write(transformed)
      }
    } else if (outputFormat === 'stream-json') {
      await structuredIO.write(outMsg)
    }

    if (
      outMsg.type !== 'control_request' &&
      outMsg.type !== 'control_response' &&
      outMsg.type !== 'control_cancel_request' &&
      outMsg.type !== 'keep_alive' &&
      outMsg.type !== 'stream_event' &&
      outMsg.type !== 'streamlined_text' &&
      outMsg.type !== 'streamlined_tool_use_summary' &&
      !(
        outMsg.type === 'system' &&
        (outMsg.subtype === 'session_state_changed' ||
          outMsg.subtype === 'task_notification' ||
          outMsg.subtype === 'task_started' ||
          outMsg.subtype === 'task_progress' ||
          outMsg.subtype === 'post_turn_summary')
      )
    ) {
      const asSdk = outMsg as unknown as SdkMessage
      if (outputFormat === 'json' && options.verbose) {
        collectedMessages.push(asSdk)
      }
      lastResultMessage = asSdk
    }
  }

  // Ensure any active initJsonSchema doesn't leak across sessions
  if (getInitJsonSchema() && !options.jsonSchema) {
    setInitJsonSchema(null as unknown as Record<string, unknown>)
  }

  const exitCode =
    lastResultMessage?.type === 'result' && lastResultMessage.is_error ? 1 : 0

  await executeSessionEndHooks({
    reason: exitCode === 0 ? 'other' : 'error',
    permissionMode: store.getState().toolPermissionContext.mode,
  })
  logHeadlessProfilerTurn()
  saveCurrentSessionCosts()
  await drainPendingExtraction()
  if (getAllMcpClients().length > 0) {
    const { cleanupAllMcpClients } = await import('../services/mcp/client.js')
    await cleanupAllMcpClients().catch(() => {})
  }
  await flushSessionStorage()

  if (!options.skipExit) {
    gracefulShutdownSync(exitCode)
  }

  return {
    exitCode,
    lastMessage: lastResultMessage,
    messages: collectedMessages,
  }
}
