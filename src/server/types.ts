import type { SDKControlResponse } from '../entrypoints/sdk/control_types.js'
import type { Message } from '../types/message.js'
import type { PermissionResult } from '../types/permissions.js'
import type { RemoteMessageContent } from '../utilities/teleport/types.js'

export type DirectConnectConfig = {
  serverUrl: string
  authToken?: string
  sessionId?: string
  wsHeaders?: Record<string, string>
}

export type DirectConnectSessionState = {
  sessionId: string
  serverUrl: string
  wsUrl: string
  isConnected: boolean
}

export type DirectConnectPermissionRequest = {
  requestId: string
  toolName: string
  input: Record<string, unknown>
  toolUseId: string
  description?: string
  blockedPath?: string
}

export type DirectConnectCallbacks = {
  onMessage: (message: Message) => void
  onPermissionRequest: (
    request: DirectConnectPermissionRequest,
    requestId: string,
  ) => void
  onConnected?: () => void
  onDisconnected?: () => void
  onError?: (error: Error) => void
  onResult?: (response?: SDKControlResponse) => void
}

export type ServerSessionResponse = {
  session_id: string
  ws_url: string
  work_dir?: string
}

export type DirectConnectSendFn = (
  content: RemoteMessageContent,
) => Promise<boolean>

export type DirectConnectRespondPermissionFn = (
  requestId: string,
  result: PermissionResult,
) => void
