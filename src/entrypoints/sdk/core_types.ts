import type {
  ContentBlockParam,
  Message as APIAssistantMessage,
  MessageParam,
  RawMessageStreamEvent,
} from '@anthropic-ai/sdk/resources/messages.mjs'
import type { UUID } from 'crypto'
import type { z } from 'zod/v4'
import type {
  AccountInfoSchema,
  AgentDefinitionSchema,
  AgentInfoSchema,
  ApiKeySourceSchema,
  ConfigScopeSchema,
  EXIT_REASONS,
  ExitReasonSchema,
  FastModeStateSchema,
  HOOK_EVENTS,
  HookEventSchema,
  HookInputSchema,
  McpClaudeAIProxyServerConfigSchema,
  McpHttpServerConfigSchema,
  McpSSEServerConfigSchema,
  McpSdkServerConfigSchema,
  McpServerConfigForProcessTransportSchema,
  McpServerStatusSchema,
  McpSetServersResultSchema,
  McpStdioServerConfigSchema,
  ModelInfoSchema,
  ModelUsageSchema,
  OutputFormatSchema,
  PermissionBehaviorSchema,
  PermissionDecisionClassificationSchema,
  PermissionModeSchema,
  PermissionResultSchema,
  PermissionRuleValueSchema,
  PermissionUpdateDestinationSchema,
  PermissionUpdateSchema,
  RewindFilesResultSchema,
  SDKAPIRetryMessageSchema,
  SDKAssistantMessageErrorSchema,
  SDKAuthStatusMessageSchema,
  SDKCompactBoundaryMessageSchema,
  SDKElicitationCompleteMessageSchema,
  SDKFilesPersistedEventSchema,
  SDKHookProgressMessageSchema,
  SDKHookResponseMessageSchema,
  SDKHookStartedMessageSchema,
  SDKLocalCommandOutputMessageSchema,
  SDKPermissionDenialSchema,
  SDKPostTurnSummaryMessageSchema,
  SDKPromptSuggestionMessageSchema,
  SDKRateLimitEventSchema,
  SDKRateLimitInfoSchema,
  SDKSessionInfoSchema,
  SDKSessionStateChangedMessageSchema,
  SDKStatusMessageSchema,
  SDKStatusSchema,
  SDKStreamlinedTextMessageSchema,
  SDKStreamlinedToolUseSummaryMessageSchema,
  SDKSystemMessageSchema,
  SDKTaskNotificationMessageSchema,
  SDKTaskProgressMessageSchema,
  SDKTaskStartedMessageSchema,
  SDKToolProgressMessageSchema,
  SDKToolUseSummaryMessageSchema,
  SdkBetaSchema,
  SdkPluginConfigSchema,
  SettingSourceSchema,
  SlashCommandSchema,
  ThinkingConfigSchema,
} from './core_schemas.js'
import type { NonNullableUsage } from './sdk_utility_types.js'

export { EXIT_REASONS, HOOK_EVENTS } from './core_schemas.js'
export type {
  SandboxFilesystemConfig,
  SandboxIgnoreViolations,
  SandboxNetworkConfig,
  SandboxSettings,
} from '../sandbox_types.js'
export type { NonNullableUsage } from './sdk_utility_types.js'

export type ModelUsage = z.infer<ReturnType<typeof ModelUsageSchema>>
export type OutputFormat = z.infer<ReturnType<typeof OutputFormatSchema>>
export type ApiKeySource = z.infer<ReturnType<typeof ApiKeySourceSchema>>
export type ConfigScope = z.infer<ReturnType<typeof ConfigScopeSchema>>
export type SdkBeta = z.infer<ReturnType<typeof SdkBetaSchema>>
export type ThinkingConfig = z.infer<ReturnType<typeof ThinkingConfigSchema>>

export type McpStdioServerConfig = z.infer<
  ReturnType<typeof McpStdioServerConfigSchema>
>
export type McpSSEServerConfig = z.infer<
  ReturnType<typeof McpSSEServerConfigSchema>
>
export type McpHttpServerConfig = z.infer<
  ReturnType<typeof McpHttpServerConfigSchema>
>
export type McpSdkServerConfig = z.infer<
  ReturnType<typeof McpSdkServerConfigSchema>
>
export type McpServerConfigForProcessTransport = z.infer<
  ReturnType<typeof McpServerConfigForProcessTransportSchema>
>
export type McpClaudeAIProxyServerConfig = z.infer<
  ReturnType<typeof McpClaudeAIProxyServerConfigSchema>
>
export type McpServerStatus = z.infer<ReturnType<typeof McpServerStatusSchema>>
export type McpSetServersResult = z.infer<
  ReturnType<typeof McpSetServersResultSchema>
>

export type PermissionUpdateDestination = z.infer<
  ReturnType<typeof PermissionUpdateDestinationSchema>
>
export type PermissionBehavior = z.infer<
  ReturnType<typeof PermissionBehaviorSchema>
>
export type PermissionRuleValue = z.infer<
  ReturnType<typeof PermissionRuleValueSchema>
>
export type PermissionMode = z.infer<ReturnType<typeof PermissionModeSchema>>
export type PermissionUpdate = z.infer<
  ReturnType<typeof PermissionUpdateSchema>
>
export type PermissionDecisionClassification = z.infer<
  ReturnType<typeof PermissionDecisionClassificationSchema>
>
export type PermissionResult = z.infer<
  ReturnType<typeof PermissionResultSchema>
>

export type HookEvent = (typeof HOOK_EVENTS)[number] &
  z.infer<ReturnType<typeof HookEventSchema>>
export type ExitReason = (typeof EXIT_REASONS)[number] &
  z.infer<ReturnType<typeof ExitReasonSchema>>
export type HookInput = z.infer<ReturnType<typeof HookInputSchema>>
export type HookJSONOutput = Record<string, unknown>

export type SlashCommand = z.infer<ReturnType<typeof SlashCommandSchema>>
export type AgentInfo = z.infer<ReturnType<typeof AgentInfoSchema>>
export type ModelInfo = z.infer<ReturnType<typeof ModelInfoSchema>>
export type AccountInfo = z.infer<ReturnType<typeof AccountInfoSchema>>
export type AgentDefinition = z.infer<ReturnType<typeof AgentDefinitionSchema>>
export type SettingSource = z.infer<ReturnType<typeof SettingSourceSchema>>
export type SdkPluginConfig = z.infer<ReturnType<typeof SdkPluginConfigSchema>>
export type RewindFilesResult = z.infer<
  ReturnType<typeof RewindFilesResultSchema>
>
export type FastModeState = z.infer<ReturnType<typeof FastModeStateSchema>>
export type SDKAssistantMessageError = z.infer<
  ReturnType<typeof SDKAssistantMessageErrorSchema>
>
export type SDKStatus = z.infer<ReturnType<typeof SDKStatusSchema>>

export type SDKUserMessage = {
  type: 'user'
  message: MessageParam & {
    role: 'user'
    content: string | ContentBlockParam[]
  }
  parent_tool_use_id: string | null
  isSynthetic?: boolean
  tool_use_result?: unknown
  priority?: 'now' | 'next' | 'later'
  timestamp?: string
  uuid?: UUID | string
  session_id?: string
}

export type SDKUserMessageReplay = Omit<
  SDKUserMessage,
  'uuid' | 'session_id'
> & {
  uuid: UUID | string
  session_id: string
  isReplay: true
}

export type SDKAssistantMessage = {
  type: 'assistant'
  message: APIAssistantMessage
  parent_tool_use_id: string | null
  error?: SDKAssistantMessageError
  uuid: UUID | string
  session_id: string
}

export type SDKPartialAssistantMessage = {
  type: 'stream_event'
  event: RawMessageStreamEvent
  parent_tool_use_id: string | null
  uuid: UUID | string
  session_id: string
}

export type SDKPermissionDenial = z.infer<
  ReturnType<typeof SDKPermissionDenialSchema>
>

export type SDKResultSuccess = {
  type: 'result'
  subtype: 'success'
  duration_ms: number
  duration_api_ms: number
  is_error: boolean
  num_turns: number
  result: string
  stop_reason: string | null
  total_cost_usd: number
  usage: NonNullableUsage
  modelUsage: Record<string, ModelUsage>
  permission_denials: SDKPermissionDenial[]
  structured_output?: unknown
  fast_mode_state?: FastModeState
  uuid: UUID | string
  session_id: string
}

export type SDKResultError = {
  type: 'result'
  subtype:
    | 'error_during_execution'
    | 'error_max_turns'
    | 'error_max_budget_usd'
    | 'error_max_structured_output_retries'
  duration_ms: number
  duration_api_ms: number
  is_error: boolean
  num_turns: number
  stop_reason: string | null
  total_cost_usd: number
  usage: NonNullableUsage
  modelUsage: Record<string, ModelUsage>
  permission_denials: SDKPermissionDenial[]
  errors: string[]
  fast_mode_state?: FastModeState
  uuid: UUID | string
  session_id: string
}

export type SDKResultMessage = SDKResultSuccess | SDKResultError
export type SDKSystemMessage = z.infer<
  ReturnType<typeof SDKSystemMessageSchema>
>
export type SDKCompactBoundaryMessage = z.infer<
  ReturnType<typeof SDKCompactBoundaryMessageSchema>
>
export type SDKStatusMessage = z.infer<
  ReturnType<typeof SDKStatusMessageSchema>
>
export type SDKPostTurnSummaryMessage = z.infer<
  ReturnType<typeof SDKPostTurnSummaryMessageSchema>
>
export type SDKAPIRetryMessage = z.infer<
  ReturnType<typeof SDKAPIRetryMessageSchema>
>
export type SDKLocalCommandOutputMessage = z.infer<
  ReturnType<typeof SDKLocalCommandOutputMessageSchema>
>
export type SDKHookStartedMessage = z.infer<
  ReturnType<typeof SDKHookStartedMessageSchema>
>
export type SDKHookProgressMessage = z.infer<
  ReturnType<typeof SDKHookProgressMessageSchema>
>
export type SDKHookResponseMessage = z.infer<
  ReturnType<typeof SDKHookResponseMessageSchema>
>
export type SDKToolProgressMessage = z.infer<
  ReturnType<typeof SDKToolProgressMessageSchema>
>
export type SDKAuthStatusMessage = z.infer<
  ReturnType<typeof SDKAuthStatusMessageSchema>
>
export type SDKFilesPersistedEvent = z.infer<
  ReturnType<typeof SDKFilesPersistedEventSchema>
>
export type SDKTaskNotificationMessage = z.infer<
  ReturnType<typeof SDKTaskNotificationMessageSchema>
>
export type SDKTaskStartedMessage = z.infer<
  ReturnType<typeof SDKTaskStartedMessageSchema>
>
export type SDKSessionStateChangedMessage = z.infer<
  ReturnType<typeof SDKSessionStateChangedMessageSchema>
>
export type SDKTaskProgressMessage = z.infer<
  ReturnType<typeof SDKTaskProgressMessageSchema>
>
export type SDKToolUseSummaryMessage = z.infer<
  ReturnType<typeof SDKToolUseSummaryMessageSchema>
>
export type SDKRateLimitInfo = z.infer<
  ReturnType<typeof SDKRateLimitInfoSchema>
>
export type SDKRateLimitEvent = z.infer<
  ReturnType<typeof SDKRateLimitEventSchema>
>
export type SDKElicitationCompleteMessage = z.infer<
  ReturnType<typeof SDKElicitationCompleteMessageSchema>
>
export type SDKPromptSuggestionMessage = z.infer<
  ReturnType<typeof SDKPromptSuggestionMessageSchema>
>
export type SDKStreamlinedTextMessage = z.infer<
  ReturnType<typeof SDKStreamlinedTextMessageSchema>
>
export type SDKStreamlinedToolUseSummaryMessage = z.infer<
  ReturnType<typeof SDKStreamlinedToolUseSummaryMessageSchema>
>
export type SDKSessionInfo = z.infer<ReturnType<typeof SDKSessionInfoSchema>>

export type SDKMessage =
  | SDKAssistantMessage
  | SDKUserMessage
  | SDKUserMessageReplay
  | SDKResultMessage
  | SDKSystemMessage
  | SDKPartialAssistantMessage
  | SDKCompactBoundaryMessage
  | SDKStatusMessage
  | SDKAPIRetryMessage
  | SDKLocalCommandOutputMessage
  | SDKHookStartedMessage
  | SDKHookProgressMessage
  | SDKHookResponseMessage
  | SDKToolProgressMessage
  | SDKAuthStatusMessage
  | SDKTaskNotificationMessage
  | SDKTaskStartedMessage
  | SDKTaskProgressMessage
  | SDKSessionStateChangedMessage
  | SDKFilesPersistedEvent
  | SDKToolUseSummaryMessage
  | SDKRateLimitEvent
  | SDKElicitationCompleteMessage
  | SDKPromptSuggestionMessage
