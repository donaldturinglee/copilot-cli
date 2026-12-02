import { z } from 'zod/v4'
import { lazySchema } from '../../utilities/lazy_schema.js'
import {
  AccountInfoSchema,
  AgentDefinitionSchema,
  AgentInfoSchema,
  FastModeStateSchema,
  HookEventSchema,
  HookInputSchema,
  McpServerConfigForProcessTransportSchema,
  McpServerStatusSchema,
  ModelInfoSchema,
  PermissionModeSchema,
  PermissionUpdateSchema,
  SDKMessageSchema,
  SDKPostTurnSummaryMessageSchema,
  SDKStreamlinedTextMessageSchema,
  SDKStreamlinedToolUseSummaryMessageSchema,
  SDKUserMessageSchema,
  SlashCommandSchema,
} from './core_schemas.js'

export const JSONRPCMessagePlaceholder = lazySchema(() => z.unknown())

export const SDKHookCallbackMatcherSchema = lazySchema(() =>
  z.object({
    matcher: z.string().optional(),
    hookCallbackIds: z.array(z.string()),
    timeout: z.number().optional(),
  }),
)

export const SDKControlInitializeRequestSchema = lazySchema(() =>
  z.object({
    subtype: z.literal('initialize'),
    hooks: z
      .record(HookEventSchema(), z.array(SDKHookCallbackMatcherSchema()))
      .optional(),
    sdkMcpServers: z.array(z.string()).optional(),
    jsonSchema: z.record(z.string(), z.unknown()).optional(),
    systemPrompt: z.string().optional(),
    appendSystemPrompt: z.string().optional(),
    agents: z.record(z.string(), AgentDefinitionSchema()).optional(),
    promptSuggestions: z.boolean().optional(),
    agentProgressSummaries: z.boolean().optional(),
  }),
)

export const SDKControlInitializeResponseSchema = lazySchema(() =>
  z.object({
    commands: z.array(SlashCommandSchema()),
    agents: z.array(AgentInfoSchema()),
    output_style: z.string(),
    available_output_styles: z.array(z.string()),
    models: z.array(ModelInfoSchema()),
    account: AccountInfoSchema(),
    pid: z.number().optional(),
    fast_mode_state: FastModeStateSchema().optional(),
  }),
)

export const SDKControlInterruptRequestSchema = lazySchema(() =>
  z.object({
    subtype: z.literal('interrupt'),
  }),
)

export const SDKControlEndSessionRequestSchema = lazySchema(() =>
  z.object({
    subtype: z.literal('end_session'),
    reason: z.string().optional(),
  }),
)

export const SDKControlPermissionRequestSchema = lazySchema(() =>
  z.object({
    subtype: z.literal('can_use_tool'),
    tool_name: z.string(),
    input: z.record(z.string(), z.unknown()),
    permission_suggestions: z.array(PermissionUpdateSchema()).optional(),
    blocked_path: z.string().optional(),
    decision_reason: z.string().optional(),
    title: z.string().optional(),
    display_name: z.string().optional(),
    tool_use_id: z.string(),
    agent_id: z.string().optional(),
    description: z.string().optional(),
  }),
)

export const SDKControlSetPermissionModeRequestSchema = lazySchema(() =>
  z.object({
    subtype: z.literal('set_permission_mode'),
    mode: PermissionModeSchema(),
    ultraplan: z.boolean().optional(),
  }),
)

export const SDKControlSetModelRequestSchema = lazySchema(() =>
  z.object({
    subtype: z.literal('set_model'),
    model: z.string().optional(),
  }),
)

export const SDKControlSetMaxThinkingTokensRequestSchema = lazySchema(() =>
  z.object({
    subtype: z.literal('set_max_thinking_tokens'),
    max_thinking_tokens: z.number().nullable(),
  }),
)

export const SDKControlMcpStatusRequestSchema = lazySchema(() =>
  z.object({
    subtype: z.literal('mcp_status'),
  }),
)

export const SDKControlMcpStatusResponseSchema = lazySchema(() =>
  z.object({
    mcpServers: z.array(McpServerStatusSchema()),
  }),
)

export const SDKControlGetContextUsageRequestSchema = lazySchema(() =>
  z.object({
    subtype: z.literal('get_context_usage'),
  }),
)

export const SDKControlGetContextUsageResponseSchema = lazySchema(() =>
  z.object({
    categories: z.array(
      z.object({
        name: z.string(),
        tokens: z.number(),
        color: z.string(),
        isDeferred: z.boolean().optional(),
      }),
    ),
    totalTokens: z.number(),
    maxTokens: z.number(),
    rawMaxTokens: z.number(),
    percentage: z.number(),
    gridRows: z.array(
      z.array(
        z.object({
          color: z.string(),
          isFilled: z.boolean(),
          categoryName: z.string(),
          tokens: z.number(),
          percentage: z.number(),
          squareFullness: z.number(),
        }),
      ),
    ),
    model: z.string(),
    memoryFiles: z.array(
      z.object({ path: z.string(), type: z.string(), tokens: z.number() }),
    ),
    mcpTools: z.array(
      z.object({
        name: z.string(),
        serverName: z.string(),
        tokens: z.number(),
        isLoaded: z.boolean().optional(),
      }),
    ),
    agents: z.array(
      z.object({ agentType: z.string(), source: z.string(), tokens: z.number() }),
    ),
    isAutoCompactEnabled: z.boolean(),
    apiUsage: z
      .object({
        input_tokens: z.number(),
        output_tokens: z.number(),
        cache_creation_input_tokens: z.number(),
        cache_read_input_tokens: z.number(),
      })
      .nullable(),
  }),
)

export const SDKControlRewindFilesRequestSchema = lazySchema(() =>
  z.object({
    subtype: z.literal('rewind_files'),
    user_message_id: z.string(),
    dry_run: z.boolean().optional(),
  }),
)

export const SDKControlRewindFilesResponseSchema = lazySchema(() =>
  z.object({
    canRewind: z.boolean(),
    error: z.string().optional(),
    filesChanged: z.array(z.string()).optional(),
    insertions: z.number().optional(),
    deletions: z.number().optional(),
  }),
)

export const SDKControlCancelAsyncMessageRequestSchema = lazySchema(() =>
  z.object({
    subtype: z.literal('cancel_async_message'),
    message_uuid: z.string(),
  }),
)

export const SDKControlCancelAsyncMessageResponseSchema = lazySchema(() =>
  z.object({
    cancelled: z.boolean(),
  }),
)

export const SDKControlSeedReadStateRequestSchema = lazySchema(() =>
  z.object({
    subtype: z.literal('seed_read_state'),
    path: z.string(),
    mtime: z.number(),
  }),
)

export const SDKHookCallbackRequestSchema = lazySchema(() =>
  z.object({
    subtype: z.literal('hook_callback'),
    callback_id: z.string(),
    input: HookInputSchema(),
    tool_use_id: z.string().optional(),
  }),
)

export const SDKControlMcpMessageRequestSchema = lazySchema(() =>
  z.object({
    subtype: z.literal('mcp_message'),
    server_name: z.string(),
    message: JSONRPCMessagePlaceholder(),
  }),
)

export const SDKControlMcpSetServersRequestSchema = lazySchema(() =>
  z.object({
    subtype: z.literal('mcp_set_servers'),
    servers: z.record(z.string(), McpServerConfigForProcessTransportSchema()),
  }),
)

export const SDKControlMcpSetServersResponseSchema = lazySchema(() =>
  z.object({
    added: z.array(z.string()),
    removed: z.array(z.string()),
    errors: z.record(z.string(), z.string()),
  }),
)

export const SDKControlReloadPluginsRequestSchema = lazySchema(() =>
  z.object({
    subtype: z.literal('reload_plugins'),
  }),
)

export const SDKControlReloadPluginsResponseSchema = lazySchema(() =>
  z.object({
    commands: z.array(SlashCommandSchema()),
    agents: z.array(AgentInfoSchema()),
    plugins: z.array(
      z.object({
        name: z.string(),
        path: z.string(),
        source: z.string().optional(),
      }),
    ),
    mcpServers: z.array(McpServerStatusSchema()),
    error_count: z.number(),
  }),
)

export const SDKControlMcpReconnectRequestSchema = lazySchema(() =>
  z.object({
    subtype: z.literal('mcp_reconnect'),
    serverName: z.string(),
  }),
)

export const SDKControlMcpToggleRequestSchema = lazySchema(() =>
  z.object({
    subtype: z.literal('mcp_toggle'),
    serverName: z.string(),
    enabled: z.boolean(),
  }),
)

export const SDKControlStopTaskRequestSchema = lazySchema(() =>
  z.object({
    subtype: z.literal('stop_task'),
    task_id: z.string(),
  }),
)

export const SDKControlApplyFlagSettingsRequestSchema = lazySchema(() =>
  z.object({
    subtype: z.literal('apply_flag_settings'),
    settings: z.record(z.string(), z.unknown()),
  }),
)

export const SDKControlGetSettingsRequestSchema = lazySchema(() =>
  z.object({
    subtype: z.literal('get_settings'),
  }),
)

export const SDKControlGetSettingsResponseSchema = lazySchema(() =>
  z.object({
    effective: z.record(z.string(), z.unknown()),
    sources: z.array(
      z.object({
        source: z.enum([
          'userSettings',
          'projectSettings',
          'localSettings',
          'flagSettings',
          'policySettings',
        ]),
        settings: z.record(z.string(), z.unknown()),
      }),
    ),
    applied: z
      .object({
        model: z.string(),
        effort: z.enum(['low', 'medium', 'high', 'max']).nullable(),
      })
      .optional(),
  }),
)

export const SDKControlElicitationRequestSchema = lazySchema(() =>
  z.object({
    subtype: z.literal('elicitation'),
    mcp_server_name: z.string(),
    message: z.string(),
    mode: z.enum(['form', 'url']).optional(),
    url: z.string().optional(),
    elicitation_id: z.string().optional(),
    requested_schema: z.record(z.string(), z.unknown()).optional(),
  }),
)

export const SDKControlElicitationResponseSchema = lazySchema(() =>
  z.object({
    action: z.enum(['accept', 'decline', 'cancel']),
    content: z.record(z.string(), z.unknown()).optional(),
  }),
)

export const SDKControlRequestInnerSchema = lazySchema(() =>
  z.union([
    SDKControlInterruptRequestSchema(),
    SDKControlEndSessionRequestSchema(),
    SDKControlPermissionRequestSchema(),
    SDKControlInitializeRequestSchema(),
    SDKControlSetPermissionModeRequestSchema(),
    SDKControlSetModelRequestSchema(),
    SDKControlSetMaxThinkingTokensRequestSchema(),
    SDKControlMcpStatusRequestSchema(),
    SDKControlGetContextUsageRequestSchema(),
    SDKHookCallbackRequestSchema(),
    SDKControlMcpMessageRequestSchema(),
    SDKControlRewindFilesRequestSchema(),
    SDKControlCancelAsyncMessageRequestSchema(),
    SDKControlSeedReadStateRequestSchema(),
    SDKControlMcpSetServersRequestSchema(),
    SDKControlReloadPluginsRequestSchema(),
    SDKControlMcpReconnectRequestSchema(),
    SDKControlMcpToggleRequestSchema(),
    SDKControlStopTaskRequestSchema(),
    SDKControlApplyFlagSettingsRequestSchema(),
    SDKControlGetSettingsRequestSchema(),
    SDKControlElicitationRequestSchema(),
  ]),
)

export const SDKControlRequestSchema = lazySchema(() =>
  z.object({
    type: z.literal('control_request'),
    request_id: z.string(),
    request: SDKControlRequestInnerSchema(),
  }),
)

export const ControlResponseSchema = lazySchema(() =>
  z.object({
    subtype: z.literal('success'),
    request_id: z.string(),
    response: z.record(z.string(), z.unknown()).optional(),
  }),
)

export const ControlErrorResponseSchema = lazySchema(() =>
  z.object({
    subtype: z.literal('error'),
    request_id: z.string(),
    error: z.string(),
    pending_permission_requests: z
      .array(z.lazy(() => SDKControlRequestSchema()))
      .optional(),
  }),
)

export const SDKControlResponseSchema = lazySchema(() =>
  z.object({
    type: z.literal('control_response'),
    response: z.union([ControlResponseSchema(), ControlErrorResponseSchema()]),
    uuid: z.string().optional(),
  }),
)

export const SDKControlCancelRequestSchema = lazySchema(() =>
  z.object({
    type: z.literal('control_cancel_request'),
    request_id: z.string(),
  }),
)

export const SDKKeepAliveMessageSchema = lazySchema(() =>
  z.object({
    type: z.literal('keep_alive'),
  }),
)

export const SDKUpdateEnvironmentVariablesMessageSchema = lazySchema(() =>
  z.object({
    type: z.literal('update_environment_variables'),
    variables: z.record(z.string(), z.string()),
  }),
)

export const StdoutMessageSchema = lazySchema(() =>
  z.union([
    SDKMessageSchema(),
    SDKStreamlinedTextMessageSchema(),
    SDKStreamlinedToolUseSummaryMessageSchema(),
    SDKPostTurnSummaryMessageSchema(),
    SDKControlResponseSchema(),
    SDKControlRequestSchema(),
    SDKControlCancelRequestSchema(),
    SDKKeepAliveMessageSchema(),
  ]),
)

export const StdinMessageSchema = lazySchema(() =>
  z.union([
    SDKUserMessageSchema(),
    SDKControlRequestSchema(),
    SDKControlResponseSchema(),
    SDKKeepAliveMessageSchema(),
    SDKUpdateEnvironmentVariablesMessageSchema(),
  ]),
)
