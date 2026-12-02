import type { BetaRawMessageStreamEvent } from '@anthropic-ai/sdk/resources/beta/messages/messages.mjs'
import type {
  SDKControlRequest,
  SDKControlResponse,
} from '../entrypoints/sdk/control_types.js'
import type { SDKMessage } from '../entrypoints/sdk/core_types.js'
import type { Message } from '../types/message.js'
import type { PermissionResult } from '../types/permissions.js'
import { logForDebugging } from '../utilities/debug.js'
import { sendEventToRemoteSession } from '../utilities/teleport/api.js'
import type { RemoteMessageContent } from '../utilities/teleport/types.js'
import type { PendingPermissionRequest } from './remote_permission_bridge.js'
import {
  convertSdkMessage,
  isControlRequest,
  isControlResponse,
  isResultMessage,
  type RemoteInboundMessage,
} from './sdk_message_adapter.js'
import {
  SessionsWebSocket,
  type SessionsWebSocketOptions,
} from './sessions_websocket.js'

export type RemoteSessionConfig = {
  sessionId: string
  accessToken: string
  orgUuid: string
  hasInitialPrompt: boolean
}

export type RemoteSessionCallbacks = {
  onMessage: (message: Message) => void
  onStreamEvent?: (event: BetaRawMessageStreamEvent) => void
  onPermissionRequest: (
    request: PendingPermissionRequest,
    requestId: string,
  ) => void
  onConnected?: () => void
  onDisconnected?: () => void
  onError?: (error: Error) => void
  onComplete?: () => void
}

export type RemoteSessionManagerDeps = {
  wsOptions?: SessionsWebSocketOptions
  sendEventFn?: (
    sessionId: string,
    content: RemoteMessageContent,
  ) => Promise<boolean>
}

export class RemoteSessionManager {
  private websocket: SessionsWebSocket | null = null
  private pendingPermissionRequests = new Map<
    string,
    PendingPermissionRequest
  >()

  private readonly config: RemoteSessionConfig
  private readonly callbacks: RemoteSessionCallbacks
  private readonly deps?: RemoteSessionManagerDeps

  constructor(
    config: RemoteSessionConfig,
    callbacks: RemoteSessionCallbacks,
    deps?: RemoteSessionManagerDeps,
  ) {
    this.config = config
    this.callbacks = callbacks
    this.deps = deps
  }

  connect(): void {
    logForDebugging(
      `[RemoteSessionManager] Connecting to session ${this.config.sessionId}`,
    )

    this.websocket = new SessionsWebSocket(
      this.config.sessionId,
      this.config.orgUuid,
      this.config.accessToken,
      {
        onMessage: message => this.handleMessage(message),
        onConnect: () => this.callbacks.onConnected?.(),
        onDisconnect: () => this.callbacks.onDisconnected?.(),
        onError: err => this.callbacks.onError?.(err),
      },
      this.deps?.wsOptions,
    )
    void this.websocket.connect()
  }

  private handleMessage(message: RemoteInboundMessage): void {
    if (isControlRequest(message)) {
      this.handleControlRequest(message)
      return
    }
    if (isControlResponse(message)) {
      return
    }
    if (isResultMessage(message)) {
      const converted = convertSdkMessage(message)
      if (converted.type === 'message') {
        this.callbacks.onMessage(converted.message)
      }
      this.callbacks.onComplete?.()
      return
    }

    const converted = convertSdkMessage(message as SDKMessage)
    if (converted.type === 'message') {
      this.callbacks.onMessage(converted.message)
    } else if (converted.type === 'stream_event') {
      this.callbacks.onStreamEvent?.(converted.event)
    }
  }

  private handleControlRequest(message: SDKControlRequest): void {
    const { request_id, request } = message
    if (request.subtype === 'can_use_tool') {
      const pending: PendingPermissionRequest = {
        requestId: request_id,
        toolName: request.tool_name,
        input: request.input,
        toolUseId: request.tool_use_id,
        description: request.description,
        permissionSuggestions: request.permission_suggestions,
        blockedPath: request.blocked_path,
      }
      this.pendingPermissionRequests.set(request_id, pending)
      this.callbacks.onPermissionRequest(pending, request_id)
      return
    }

    const errorResponse: SDKControlResponse = {
      type: 'control_response',
      response: {
        subtype: 'error',
        request_id,
        error: `RemoteSessionManager cannot handle control_request subtype: ${request.subtype}`,
      },
    }
    this.websocket?.sendControlResponse(errorResponse)
  }

  async sendMessage(content: RemoteMessageContent): Promise<boolean> {
    const sender = this.deps?.sendEventFn ?? sendEventToRemoteSession
    return sender(this.config.sessionId, content)
  }

  respondToPermissionRequest(
    requestId: string,
    result: PermissionResult,
  ): void {
    const pending = this.pendingPermissionRequests.get(requestId)
    if (!pending) {
      logForDebugging(
        `[RemoteSessionManager] Unknown permission request ID: ${requestId}`,
        { level: 'error' },
      )
      return
    }
    this.pendingPermissionRequests.delete(requestId)

    const response: SDKControlResponse =
      result.behavior === 'allow'
        ? {
            type: 'control_response',
            response: {
              subtype: 'success',
              request_id: requestId,
              response: {
                behavior: 'allow',
                updatedInput: result.updatedInput ?? pending.input,
                ...('updatedPermissions' in result && result.updatedPermissions
                  ? { updatedPermissions: result.updatedPermissions }
                  : {}),
              },
            },
          }
        : {
            type: 'control_response',
            response: {
              subtype: 'success',
              request_id: requestId,
              response: {
                behavior: 'deny',
                message: result.message,
              },
            },
          }

    this.websocket?.sendControlResponse(response)
  }

  isConnected(): boolean {
    return this.websocket?.isConnected() ?? false
  }

  cancelSession(): void {
    this.websocket?.sendControlRequest({ type: 'interrupt' })
  }

  getSessionId(): string {
    return this.config.sessionId
  }

  getPendingPermissionRequests(): ReadonlyMap<
    string,
    PendingPermissionRequest
  > {
    return this.pendingPermissionRequests
  }

  disconnect(): void {
    this.websocket?.close()
    this.websocket = null
    this.pendingPermissionRequests.clear()
  }
}

export function createRemoteSessionConfig(
  sessionId: string,
  accessToken: string,
  orgUuid: string,
  hasInitialPrompt = false,
): RemoteSessionConfig {
  return {
    sessionId,
    accessToken,
    orgUuid,
    hasInitialPrompt,
  }
}
