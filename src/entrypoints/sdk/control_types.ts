import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js'
import type { z } from 'zod/v4'
import type {
  ControlErrorResponseSchema,
  ControlResponseSchema,
  SDKControlApplyFlagSettingsRequestSchema,
  SDKControlCancelAsyncMessageRequestSchema,
  SDKControlCancelAsyncMessageResponseSchema,
  SDKControlCancelRequestSchema,
  SDKControlElicitationRequestSchema,
  SDKControlElicitationResponseSchema,
  SDKControlEndSessionRequestSchema,
  SDKControlGetContextUsageRequestSchema,
  SDKControlGetContextUsageResponseSchema,
  SDKControlGetSettingsRequestSchema,
  SDKControlGetSettingsResponseSchema,
  SDKControlInitializeRequestSchema,
  SDKControlInitializeResponseSchema,
  SDKControlInterruptRequestSchema,
  SDKControlMcpReconnectRequestSchema,
  SDKControlMcpSetServersRequestSchema,
  SDKControlMcpSetServersResponseSchema,
  SDKControlMcpStatusRequestSchema,
  SDKControlMcpStatusResponseSchema,
  SDKControlMcpToggleRequestSchema,
  SDKControlPermissionRequestSchema,
  SDKControlReloadPluginsRequestSchema,
  SDKControlReloadPluginsResponseSchema,
  SDKControlRewindFilesRequestSchema,
  SDKControlRewindFilesResponseSchema,
  SDKControlSeedReadStateRequestSchema,
  SDKControlSetMaxThinkingTokensRequestSchema,
  SDKControlSetModelRequestSchema,
  SDKControlSetPermissionModeRequestSchema,
  SDKControlStopTaskRequestSchema,
  SDKHookCallbackMatcherSchema,
  SDKHookCallbackRequestSchema,
  SDKKeepAliveMessageSchema,
  SDKUpdateEnvironmentVariablesMessageSchema,
} from './control_schemas.js'
import type {
  SDKMessage,
  SDKPartialAssistantMessage,
  SDKPostTurnSummaryMessage,
  SDKStreamlinedTextMessage,
  SDKStreamlinedToolUseSummaryMessage,
  SDKUserMessage,
} from './core_types.js'

export type { SDKPartialAssistantMessage }

export type SDKHookCallbackMatcher = z.infer<
  ReturnType<typeof SDKHookCallbackMatcherSchema>
>
export type SDKControlInitializeRequest = z.infer<
  ReturnType<typeof SDKControlInitializeRequestSchema>
>
export type SDKControlInitializeResponse = z.infer<
  ReturnType<typeof SDKControlInitializeResponseSchema>
>
export type SDKControlInterruptRequest = z.infer<
  ReturnType<typeof SDKControlInterruptRequestSchema>
>
export type SDKControlEndSessionRequest = z.infer<
  ReturnType<typeof SDKControlEndSessionRequestSchema>
>
export type SDKControlPermissionRequest = z.infer<
  ReturnType<typeof SDKControlPermissionRequestSchema>
>
export type SDKControlSetPermissionModeRequest = z.infer<
  ReturnType<typeof SDKControlSetPermissionModeRequestSchema>
>
export type SDKControlSetModelRequest = z.infer<
  ReturnType<typeof SDKControlSetModelRequestSchema>
>
export type SDKControlSetMaxThinkingTokensRequest = z.infer<
  ReturnType<typeof SDKControlSetMaxThinkingTokensRequestSchema>
>
export type SDKControlMcpStatusRequest = z.infer<
  ReturnType<typeof SDKControlMcpStatusRequestSchema>
>
export type SDKControlMcpStatusResponse = z.infer<
  ReturnType<typeof SDKControlMcpStatusResponseSchema>
>
export type SDKControlGetContextUsageRequest = z.infer<
  ReturnType<typeof SDKControlGetContextUsageRequestSchema>
>
export type SDKControlGetContextUsageResponse = z.infer<
  ReturnType<typeof SDKControlGetContextUsageResponseSchema>
>
export type SDKControlRewindFilesRequest = z.infer<
  ReturnType<typeof SDKControlRewindFilesRequestSchema>
>
export type SDKControlRewindFilesResponse = z.infer<
  ReturnType<typeof SDKControlRewindFilesResponseSchema>
>
export type SDKControlCancelAsyncMessageRequest = z.infer<
  ReturnType<typeof SDKControlCancelAsyncMessageRequestSchema>
>
export type SDKControlCancelAsyncMessageResponse = z.infer<
  ReturnType<typeof SDKControlCancelAsyncMessageResponseSchema>
>
export type SDKControlSeedReadStateRequest = z.infer<
  ReturnType<typeof SDKControlSeedReadStateRequestSchema>
>
export type SDKHookCallbackRequest = z.infer<
  ReturnType<typeof SDKHookCallbackRequestSchema>
>
export type SDKControlMcpMessageRequest = {
  subtype: 'mcp_message'
  server_name: string
  message: JSONRPCMessage
}
export type SDKControlMcpSetServersRequest = z.infer<
  ReturnType<typeof SDKControlMcpSetServersRequestSchema>
>
export type SDKControlMcpSetServersResponse = z.infer<
  ReturnType<typeof SDKControlMcpSetServersResponseSchema>
>
export type SDKControlReloadPluginsRequest = z.infer<
  ReturnType<typeof SDKControlReloadPluginsRequestSchema>
>
export type SDKControlReloadPluginsResponse = z.infer<
  ReturnType<typeof SDKControlReloadPluginsResponseSchema>
>
export type SDKControlMcpReconnectRequest = z.infer<
  ReturnType<typeof SDKControlMcpReconnectRequestSchema>
>
export type SDKControlMcpToggleRequest = z.infer<
  ReturnType<typeof SDKControlMcpToggleRequestSchema>
>
export type SDKControlStopTaskRequest = z.infer<
  ReturnType<typeof SDKControlStopTaskRequestSchema>
>
export type SDKControlApplyFlagSettingsRequest = z.infer<
  ReturnType<typeof SDKControlApplyFlagSettingsRequestSchema>
>
export type SDKControlGetSettingsRequest = z.infer<
  ReturnType<typeof SDKControlGetSettingsRequestSchema>
>
export type SDKControlGetSettingsResponse = z.infer<
  ReturnType<typeof SDKControlGetSettingsResponseSchema>
>
export type SDKControlElicitationRequest = z.infer<
  ReturnType<typeof SDKControlElicitationRequestSchema>
>
export type SDKControlElicitationResponse = z.infer<
  ReturnType<typeof SDKControlElicitationResponseSchema>
>

export type SDKControlRequestInner =
  | SDKControlInterruptRequest
  | SDKControlEndSessionRequest
  | SDKControlPermissionRequest
  | SDKControlInitializeRequest
  | SDKControlSetPermissionModeRequest
  | SDKControlSetModelRequest
  | SDKControlSetMaxThinkingTokensRequest
  | SDKControlMcpStatusRequest
  | SDKControlGetContextUsageRequest
  | SDKHookCallbackRequest
  | SDKControlMcpMessageRequest
  | SDKControlRewindFilesRequest
  | SDKControlCancelAsyncMessageRequest
  | SDKControlSeedReadStateRequest
  | SDKControlMcpSetServersRequest
  | SDKControlReloadPluginsRequest
  | SDKControlMcpReconnectRequest
  | SDKControlMcpToggleRequest
  | SDKControlStopTaskRequest
  | SDKControlApplyFlagSettingsRequest
  | SDKControlGetSettingsRequest
  | SDKControlElicitationRequest

export type SDKControlRequest = {
  type: 'control_request'
  request_id: string
  request: SDKControlRequestInner
  uuid?: string
}

export type ControlResponse = z.infer<ReturnType<typeof ControlResponseSchema>>
export type ControlErrorResponse = z.infer<
  ReturnType<typeof ControlErrorResponseSchema>
>

export type SDKControlResponse = {
  type: 'control_response'
  response: ControlResponse | ControlErrorResponse
  uuid?: string
}

export type SDKControlCancelRequest = z.infer<
  ReturnType<typeof SDKControlCancelRequestSchema>
>
export type SDKKeepAliveMessage = z.infer<
  ReturnType<typeof SDKKeepAliveMessageSchema>
>
export type SDKUpdateEnvironmentVariablesMessage = z.infer<
  ReturnType<typeof SDKUpdateEnvironmentVariablesMessageSchema>
>

export type StdoutMessage =
  | SDKMessage
  | SDKStreamlinedTextMessage
  | SDKStreamlinedToolUseSummaryMessage
  | SDKPostTurnSummaryMessage
  | SDKControlResponse
  | SDKControlRequest
  | SDKControlCancelRequest
  | SDKKeepAliveMessage

export type StdinMessage =
  | SDKUserMessage
  | SDKControlRequest
  | SDKControlResponse
  | SDKKeepAliveMessage
  | SDKUpdateEnvironmentVariablesMessage

export type {
  AgentDefinition,
  HookEvent,
  McpServerConfigForProcessTransport,
  McpServerStatus,
  ModelInfo,
  SDKMessage,
  SDKUserMessageReplay,
} from './core_types.js'
