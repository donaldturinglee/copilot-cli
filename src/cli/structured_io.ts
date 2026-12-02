import type {
  ElicitResult,
  JSONRPCMessage,
} from '@modelcontextprotocol/sdk/types.js'
import { randomUUID } from 'crypto'
import { z } from 'zod/v4'
import type {
  HookInput,
  HookJSONOutput,
  PermissionUpdate,
  SDKMessage,
  SDKUserMessage,
} from '../entrypoints/agent_sdk_types.js'
import { SDKControlElicitationResponseSchema } from '../entrypoints/sdk/control_schemas.js'
import type {
  SDKControlRequest,
  SDKControlResponse,
  StdinMessage,
  StdoutMessage,
} from '../entrypoints/sdk/control_types.js'
import type { CanUseToolFn } from '../hooks/tool_permission/use_can_use_tool.js'
import type { AnyTool, ToolUseContext } from '../tool.js'
import { type HookCallback, hookJSONOutputSchema } from '../types/hooks.js'
import type { AssistantMessage } from '../types/message.js'
import type {
  PermissionDecision,
  PermissionDecisionReason,
  PermissionUpdate as InternalPermissionUpdate,
} from '../types/permissions.js'
import { notifyCommandLifecycle } from '../utilities/command_lifecycle.js'
import { normalizeControlMessageKeys } from '../utilities/control_message_compat.js'
import { logForDebugging } from '../utilities/debug.js'
import { logForDiagnosticsNoPII } from '../utilities/diag_logs.js'
import { AbortError } from '../utilities/errors.js'
import { executePermissionRequestHooks } from '../utilities/hooks.js'
import {
  type PermissionPromptToolResult,
  permissionPromptToolResultSchema,
} from '../utilities/permissions/permission_prompt_tool_result_schema.js'
import { applyPermissionUpdates } from '../utilities/permissions/permission_update.js'
import { hasPermissionsToUseTool } from '../utilities/permissions/permissions.js'
import { writeToStdout } from '../utilities/process.js'
import {
  notifySessionStateChanged,
  type RequiresActionDetails,
  type SessionExternalMetadata,
} from '../utilities/session_state.js'
import { jsonParse, jsonStringify } from '../utilities/slow_operations.js'
import { Stream } from '../utilities/stream.js'
import { ndjsonSafeStringify } from './ndjson_safe_stringify.js'

export const SANDBOX_NETWORK_ACCESS_TOOL_NAME = 'SandboxNetworkAccess'

const MAX_RESOLVED_TOOL_USE_IDS = 1000

const sdkPermissionToolOutputSchema = () =>
  z.union([
    z.object({
      behavior: z.literal('allow'),
      updatedInput: z.record(z.string(), z.unknown()).optional(),
      updatedPermissions: z.array(z.unknown()).optional(),
      toolUseID: z.string().optional(),
    }),
    z.object({
      behavior: z.literal('deny'),
      message: z.string(),
      interrupt: z.boolean().optional(),
      toolUseID: z.string().optional(),
    }),
  ])

type SdkPermissionToolOutput = z.infer<
  ReturnType<typeof sdkPermissionToolOutputSchema>
>

function serializeDecisionReason(
  reason: PermissionDecisionReason | undefined,
): string | undefined {
  if (!reason) {
    return undefined
  }
  switch (reason.type) {
    case 'rule':
    case 'mode':
    case 'subcommandResults':
    case 'permissionPromptTool':
      return undefined
    default:
      return 'reason' in reason && typeof reason.reason === 'string'
        ? reason.reason
        : undefined
  }
}

function buildRequiresActionDetails(
  tool: AnyTool,
  input: Record<string, unknown>,
  toolUseID: string,
  requestId: string,
): RequiresActionDetails {
  let description: string
  try {
    description =
      tool.getActivityDescription?.(input) ??
      tool.getToolUseSummary?.(input) ??
      tool.userFacingName(input)
  } catch {
    description = tool.name
  }
  return {
    tool_name: tool.name,
    action_description: description,
    tool_use_id: toolUseID,
    request_id: requestId,
    input,
  }
}

function convertPermissionOutputToDecision(
  output: SdkPermissionToolOutput | PermissionPromptToolResult,
  input: Record<string, unknown>,
  toolUseContext: ToolUseContext,
): PermissionDecision {
  if (output.behavior === 'allow') {
    const updatedPermissions = (output.updatedPermissions ??
      []) as InternalPermissionUpdate[]
    if (updatedPermissions.length > 0 && toolUseContext.getAppState && toolUseContext.setAppState) {
      const currentAppState = toolUseContext.getAppState()
      const updatedCtx = applyPermissionUpdates(
        currentAppState.toolPermissionContext,
        updatedPermissions,
      )
      toolUseContext.setAppState(prev => ({
        ...prev,
        toolPermissionContext: updatedCtx,
      }))
    }
    return {
      behavior: 'allow',
      updatedInput: output.updatedInput ?? input,
      decisionReason: {
        type: 'permissionPromptTool',
        permissionPromptToolName: 'stdio',
        toolResult: output,
      },
    }
  }
  return {
    behavior: 'deny',
    message: output.message,
    decisionReason: {
      type: 'permissionPromptTool',
      permissionPromptToolName: 'stdio',
      toolResult: output,
    },
  }
}

type PendingRequest<T> = {
  resolve: (result: T) => void
  reject: (error: unknown) => void
  schema?: z.ZodType
  request: SDKControlRequest
}

export type StructuredIOOptions = {
  replayUserMessages?: boolean
  stdoutWriter?: (line: string) => void
  onParseError?: (line: string, error: unknown) => void
}

/**
 * Bidirectional NDJSON control plane for `--input-format=stream-json` /
 * `--output-format=stream-json` and `--sdk-url` sessions.
 */
export class StructuredIO {
  readonly structuredInput: AsyncGenerator<StdinMessage | SDKMessage>
  private readonly pendingRequests = new Map<string, PendingRequest<unknown>>()

  restoredWorkerState: Promise<SessionExternalMetadata | null> =
    Promise.resolve(null)

  private inputClosed = false
  private unexpectedResponseCallback?: (
    response: SDKControlResponse,
  ) => Promise<void>

  private readonly resolvedToolUseIds = new Set<string>()
  private prependedLines: string[] = []
  private onControlRequestSent?: (request: SDKControlRequest) => void
  private onControlRequestResolved?: (requestId: string) => void
  private readonly replayUserMessages?: boolean
  private readonly stdoutWriter: (line: string) => void
  private readonly onParseError?: (line: string, error: unknown) => void

  readonly outbound = new Stream<StdoutMessage>()

  constructor(
    private readonly input: AsyncIterable<string>,
    replayOrOptions?: boolean | StructuredIOOptions,
  ) {
    if (typeof replayOrOptions === 'boolean') {
      this.replayUserMessages = replayOrOptions
      this.stdoutWriter = writeToStdout
    } else {
      this.replayUserMessages = replayOrOptions?.replayUserMessages
      this.stdoutWriter = replayOrOptions?.stdoutWriter ?? writeToStdout
      this.onParseError = replayOrOptions?.onParseError
    }
    this.structuredInput = this.read()
  }

  private trackResolvedToolUseId(request: SDKControlRequest): void {
    if (request.request.subtype === 'can_use_tool') {
      this.resolvedToolUseIds.add(request.request.tool_use_id)
      if (this.resolvedToolUseIds.size > MAX_RESOLVED_TOOL_USE_IDS) {
        const first = this.resolvedToolUseIds.values().next().value
        if (first !== undefined) {
          this.resolvedToolUseIds.delete(first)
        }
      }
    }
  }

  hasResolvedToolUseId(toolUseId: string): boolean {
    return this.resolvedToolUseIds.has(toolUseId)
  }

  get resolvedToolUseIdCount(): number {
    return this.resolvedToolUseIds.size
  }

  flushInternalEvents(): Promise<void> {
    return Promise.resolve()
  }

  get internalEventsPending(): number {
    return 0
  }

  prependUserMessage(content: string): void {
    this.prependedLines.push(
      jsonStringify({
        type: 'user',
        session_id: '',
        message: { role: 'user', content },
        parent_tool_use_id: null,
      } satisfies SDKUserMessage) + '\n',
    )
  }

  private async *read(): AsyncGenerator<StdinMessage | SDKMessage> {
    let content = ''

    const splitAndProcess = async function* (this: StructuredIO) {
      for (;;) {
        if (this.prependedLines.length > 0) {
          content = this.prependedLines.join('') + content
          this.prependedLines = []
        }
        const newline = content.indexOf('\n')
        if (newline === -1) break
        const line = content.slice(0, newline).replace(/\r$/, '')
        content = content.slice(newline + 1)
        const message = await this.processLine(line)
        if (message) {
          logForDiagnosticsNoPII('info', 'cli_stdin_message_parsed', {
            type: message.type,
          })
          yield message
        }
      }
    }.bind(this)

    yield* splitAndProcess()

    for await (const block of this.input) {
      content += block
      yield* splitAndProcess()
    }
    if (content.trim()) {
      const message = await this.processLine(content.replace(/\r$/, ''))
      if (message) {
        yield message
      }
    }
    this.inputClosed = true
    for (const request of this.pendingRequests.values()) {
      request.reject(
        new Error('Tool permission stream closed before response received'),
      )
    }
  }

  getPendingPermissionRequests(): SDKControlRequest[] {
    return Array.from(this.pendingRequests.values())
      .map(entry => entry.request)
      .filter(pr => pr.request.subtype === 'can_use_tool')
  }

  setUnexpectedResponseCallback(
    callback: (response: SDKControlResponse) => Promise<void>,
  ): void {
    this.unexpectedResponseCallback = callback
  }

  injectControlResponse(response: SDKControlResponse): void {
    const requestId = response.response?.request_id
    if (!requestId) return
    const request = this.pendingRequests.get(requestId)
    if (!request) return
    this.trackResolvedToolUseId(request.request)
    this.pendingRequests.delete(requestId)
    void this.write({
      type: 'control_cancel_request',
      request_id: requestId,
    })
    if (response.response.subtype === 'error') {
      request.reject(new Error(response.response.error))
    } else {
      const result = response.response.response
      if (request.schema) {
        try {
          request.resolve(request.schema.parse(result))
        } catch (error) {
          request.reject(error)
        }
      } else {
        request.resolve({})
      }
    }
  }

  setOnControlRequestSent(
    callback: ((request: SDKControlRequest) => void) | undefined,
  ): void {
    this.onControlRequestSent = callback
  }

  setOnControlRequestResolved(
    callback: ((requestId: string) => void) | undefined,
  ): void {
    this.onControlRequestResolved = callback
  }

  private async processLine(
    line: string,
  ): Promise<StdinMessage | SDKMessage | undefined> {
    if (!line.trim()) {
      return undefined
    }
    try {
      const message = normalizeControlMessageKeys(jsonParse(line)) as
        | StdinMessage
        | SDKMessage
      if (message.type === 'keep_alive') {
        return undefined
      }
      if (message.type === 'update_environment_variables') {
        const keys = Object.keys(message.variables)
        for (const [key, value] of Object.entries(message.variables)) {
          process.env[key] = value
        }
        logForDebugging(
          `[structuredIO] applied update_environment_variables: ${keys.join(', ')}`,
        )
        return undefined
      }
      if (message.type === 'control_response') {
        const uuid =
          'uuid' in message && typeof message.uuid === 'string'
            ? message.uuid
            : undefined
        if (uuid) {
          notifyCommandLifecycle(uuid, 'completed')
        }
        const request = this.pendingRequests.get(message.response.request_id)
        if (!request) {
          const responsePayload =
            message.response.subtype === 'success'
              ? message.response.response
              : undefined
          const toolUseID = responsePayload?.toolUseID
          if (
            typeof toolUseID === 'string' &&
            this.resolvedToolUseIds.has(toolUseID)
          ) {
            logForDebugging(
              `Ignoring duplicate control_response for already-resolved toolUseID=${toolUseID} request_id=${message.response.request_id}`,
            )
            return undefined
          }
          if (this.unexpectedResponseCallback) {
            await this.unexpectedResponseCallback(message)
          }
          return undefined
        }
        this.trackResolvedToolUseId(request.request)
        this.pendingRequests.delete(message.response.request_id)
        if (
          request.request.request.subtype === 'can_use_tool' &&
          this.onControlRequestResolved
        ) {
          this.onControlRequestResolved(message.response.request_id)
        }

        if (message.response.subtype === 'error') {
          request.reject(new Error(message.response.error))
          return undefined
        }
        const result = message.response.response
        if (request.schema) {
          try {
            request.resolve(request.schema.parse(result))
          } catch (error) {
            request.reject(error)
          }
        } else {
          request.resolve({})
        }
        if (this.replayUserMessages) {
          return message
        }
        return undefined
      }
      if (
        message.type !== 'user' &&
        message.type !== 'control_request' &&
        message.type !== 'assistant' &&
        message.type !== 'system'
      ) {
        logForDebugging(
          `Ignoring unknown message type: ${(message as { type?: string }).type}`,
          { level: 'warn' },
        )
        return undefined
      }
      if (message.type === 'control_request') {
        if (!message.request) {
          throw new Error('Missing request on control_request')
        }
        return message
      }
      if (message.type === 'assistant' || message.type === 'system') {
        return message
      }
      if (message.message.role !== 'user') {
        throw new Error(
          `Expected message role 'user', got '${message.message.role}'`,
        )
      }
      return message
    } catch (error) {
      if (this.onParseError) {
        this.onParseError(line, error)
        return undefined
      }
      process.stderr.write(
        `Error parsing streaming input line: ${line}: ${String(error)}\n`,
      )
      process.exit(1)
    }
  }

  async write(message: StdoutMessage): Promise<void> {
    this.stdoutWriter(ndjsonSafeStringify(message) + '\n')
  }

  async sendRequest<Response>(
    request: SDKControlRequest['request'],
    schema: z.ZodType,
    signal?: AbortSignal,
    requestId: string = randomUUID(),
  ): Promise<Response> {
    const message: SDKControlRequest = {
      type: 'control_request',
      request_id: requestId,
      request,
    }
    if (this.inputClosed) {
      throw new Error('Stream closed')
    }
    if (signal?.aborted) {
      throw new Error('Request aborted')
    }
    this.outbound.enqueue(message)
    if (request.subtype === 'can_use_tool' && this.onControlRequestSent) {
      this.onControlRequestSent(message)
    }
    const aborted = () => {
      this.outbound.enqueue({
        type: 'control_cancel_request',
        request_id: requestId,
      })
      const pending = this.pendingRequests.get(requestId)
      if (pending) {
        this.trackResolvedToolUseId(pending.request)
        pending.reject(new AbortError())
      }
    }
    if (signal) {
      signal.addEventListener('abort', aborted, { once: true })
    }
    try {
      return await new Promise<Response>((resolve, reject) => {
        this.pendingRequests.set(requestId, {
          request: message,
          resolve: result => {
            resolve(result as Response)
          },
          reject,
          schema,
        })
      })
    } finally {
      if (signal) {
        signal.removeEventListener('abort', aborted)
      }
      this.pendingRequests.delete(requestId)
    }
  }

  createCanUseTool(
    onPermissionPrompt?: (details: RequiresActionDetails) => void,
  ): CanUseToolFn {
    return async (
      rawTool: unknown,
      input: Record<string, unknown>,
      toolUseContext: ToolUseContext,
      rawAssistantMessage: unknown,
      toolUseID?: string,
    ): Promise<PermissionDecision> => {
      const tool = rawTool as AnyTool
      const assistantMessage = rawAssistantMessage as
        | AssistantMessage
        | undefined
      const resolvedToolUseId = toolUseID ?? randomUUID()
      const sdkPromptCapableContext: ToolUseContext = {
        ...toolUseContext,
        options: {
          ...toolUseContext.options,
          isNonInteractiveSession: false,
        },
      }
      const mainPermissionResult = await hasPermissionsToUseTool(
        tool,
        input,
        sdkPromptCapableContext,
        assistantMessage,
        resolvedToolUseId,
      )
      if (
        mainPermissionResult.behavior === 'allow' ||
        mainPermissionResult.behavior === 'deny'
      ) {
        return mainPermissionResult
      }

      const hookAbortController = new AbortController()
      const parentSignal = toolUseContext.abortController.signal
      const onParentAbort = () => hookAbortController.abort()
      parentSignal.addEventListener('abort', onParentAbort, { once: true })

      try {
        const hookPromise = executePermissionRequestHooksForSDK(
          tool.name,
          input,
          toolUseContext,
          mainPermissionResult.suggestions as PermissionUpdate[] | undefined,
        ).then(decision => ({ source: 'hook' as const, decision }))

        const requestId = randomUUID()
        onPermissionPrompt?.(
          buildRequiresActionDetails(tool, input, resolvedToolUseId, requestId),
        )
        const sdkPromise = this.sendRequest<SdkPermissionToolOutput>(
          {
            subtype: 'can_use_tool',
            tool_name: tool.name,
            input,
            permission_suggestions: mainPermissionResult.suggestions as
              | PermissionUpdate[]
              | undefined,
            blocked_path: mainPermissionResult.blockedPath,
            decision_reason: serializeDecisionReason(
              mainPermissionResult.decisionReason,
            ),
            tool_use_id: resolvedToolUseId,
            agent_id: toolUseContext.agentId,
          },
          sdkPermissionToolOutputSchema(),
          hookAbortController.signal,
          requestId,
        ).then(result => ({ source: 'sdk' as const, result }))

        const winner = await Promise.race([hookPromise, sdkPromise])
        if (winner.source === 'hook') {
          if (winner.decision) {
            sdkPromise.catch(() => {})
            hookAbortController.abort()
            return winner.decision
          }
          const sdkResult = await sdkPromise
          return convertPermissionOutputToDecision(
            sdkResult.result,
            input,
            toolUseContext,
          )
        }

        return convertPermissionOutputToDecision(
          winner.result,
          input,
          toolUseContext,
        )
      } catch (error) {
        return convertPermissionOutputToDecision(
          {
            behavior: 'deny',
            message: `Tool permission request failed: ${String(error)}`,
            toolUseID: resolvedToolUseId,
          },
          input,
          toolUseContext,
        )
      } finally {
        if (this.getPendingPermissionRequests().length === 0) {
          notifySessionStateChanged('running')
        }
        parentSignal.removeEventListener('abort', onParentAbort)
      }
    }
  }

  createHookCallback(callbackId: string, timeout?: number): HookCallback {
    return {
      type: 'callback',
      timeout,
      callback: async (
        input: unknown,
        toolUseID: string | null,
        abort?: AbortSignal,
      ) => {
        try {
          const result = await this.sendRequest<HookJSONOutput>(
            {
              subtype: 'hook_callback',
              callback_id: callbackId,
              input: input as HookInput,
              tool_use_id: toolUseID || undefined,
            },
            hookJSONOutputSchema(),
            abort,
          )
          return result
        } catch {
          return {}
        }
      },
    }
  }

  async handleElicitation(
    serverName: string,
    message: string,
    requestedSchema?: Record<string, unknown>,
    signal?: AbortSignal,
    mode?: 'form' | 'url',
    url?: string,
    elicitationId?: string,
  ): Promise<ElicitResult> {
    try {
      const result = await this.sendRequest<ElicitResult>(
        {
          subtype: 'elicitation',
          mcp_server_name: serverName,
          message,
          mode,
          url,
          elicitation_id: elicitationId,
          requested_schema: requestedSchema,
        },
        SDKControlElicitationResponseSchema(),
        signal,
      )
      return result
    } catch {
      return { action: 'cancel' as const }
    }
  }

  createSandboxAskCallback(): (hostPattern: {
    host: string
    port?: number
  }) => Promise<boolean> {
    return async (hostPattern): Promise<boolean> => {
      try {
        const result = await this.sendRequest<PermissionPromptToolResult>(
          {
            subtype: 'can_use_tool',
            tool_name: SANDBOX_NETWORK_ACCESS_TOOL_NAME,
            input: { host: hostPattern.host },
            tool_use_id: randomUUID(),
            description: `Allow network connection to ${hostPattern.host}?`,
          },
          permissionPromptToolResultSchema(),
        )
        return result.behavior === 'allow'
      } catch {
        return false
      }
    }
  }

  async sendMcpMessage(
    serverName: string,
    message: JSONRPCMessage,
  ): Promise<JSONRPCMessage> {
    const response = await this.sendRequest<{ mcp_response: JSONRPCMessage }>(
      {
        subtype: 'mcp_message',
        server_name: serverName,
        message,
      },
      z.object({
        mcp_response: z.unknown(),
      }),
    )
    return response.mcp_response
  }
}

async function executePermissionRequestHooksForSDK(
  toolName: string,
  input: Record<string, unknown>,
  toolUseContext: ToolUseContext,
  suggestions: PermissionUpdate[] | undefined,
): Promise<PermissionDecision | undefined> {
  const appState = toolUseContext.getAppState?.()
  const permissionMode = appState?.toolPermissionContext.mode ?? 'default'

  const { decision } = await executePermissionRequestHooks({
    toolName,
    toolInput: input,
    suggestions: suggestions as InternalPermissionUpdate[] | undefined,
    permissionMode,
    toolUseContext,
    signal: toolUseContext.abortController.signal,
  })

  if (!decision) {
    return undefined
  }

  if (decision.behavior === 'allow') {
    const finalInput = decision.updatedInput ?? input
    const permissionUpdates = (decision.updatedPermissions ??
      []) as InternalPermissionUpdate[]
    if (permissionUpdates.length > 0 && toolUseContext.getAppState && toolUseContext.setAppState) {
      const currentAppState = toolUseContext.getAppState()
      const updatedContext = applyPermissionUpdates(
        currentAppState.toolPermissionContext,
        permissionUpdates,
      )
      toolUseContext.setAppState(prev => ({
        ...prev,
        toolPermissionContext: updatedContext,
      }))
    }
    return {
      behavior: 'allow',
      updatedInput: finalInput,
      userModified: false,
      decisionReason: {
        type: 'hook',
        hookName: 'PermissionRequest',
      },
    }
  }

  return {
    behavior: 'deny',
    message: decision.message || 'Permission denied by PermissionRequest hook',
    decisionReason: {
      type: 'hook',
      hookName: 'PermissionRequest',
    },
  }
}
