import WebSocket from 'ws'
import type {
  SDKControlRequest,
  SDKControlResponse,
} from '../entrypoints/sdk/control_types.js'
import type { SDKMessage } from '../entrypoints/sdk/core_types.js'
import {
  convertSdkMessage,
  isControlRequest,
  isControlResponse,
  type RemoteInboundMessage,
} from '../remote/sdk_message_adapter.js'
import type { WebSocketLike } from '../remote/sessions_websocket.js'
import type { PermissionResult } from '../types/permissions.js'
import { randomUUID } from '../utilities/crypto.js'
import { logForDebugging } from '../utilities/debug.js'
import { jsonParse, jsonStringify } from '../utilities/slow_operations.js'
import type { RemoteMessageContent } from '../utilities/teleport/types.js'
import { createDirectConnectWsUrl } from './create_direct_connect_session.js'
import type {
  DirectConnectCallbacks,
  DirectConnectConfig,
  DirectConnectPermissionRequest,
} from './types.js'

export type {
  DirectConnectCallbacks,
  DirectConnectConfig,
  DirectConnectPermissionRequest,
}

export type PermissionResponsePayload = PermissionResult

export type DirectConnectWsFactory = (
  url: string,
  options: { headers: Record<string, string> },
) => WebSocketLike

export class DirectConnectSessionManager {
  private ws: WebSocketLike | null = null
  private connected = false
  private readonly sessionId: string
  private readonly wsUrl: string
  private readonly config: DirectConnectConfig
  private readonly callbacks: DirectConnectCallbacks
  private readonly wsFactory: DirectConnectWsFactory
  private pendingPermissions = new Map<string, DirectConnectPermissionRequest>()

  constructor(
    config: DirectConnectConfig,
    wsUrl: string | undefined,
    callbacks: DirectConnectCallbacks,
    wsFactory?: DirectConnectWsFactory,
  ) {
    this.config = config
    this.sessionId = config.sessionId ?? randomUUID()
    this.wsUrl =
      wsUrl ?? createDirectConnectWsUrl(config.serverUrl, this.sessionId)
    this.callbacks = callbacks
    this.wsFactory =
      wsFactory ??
      ((url, opts) => new WebSocket(url, opts) as unknown as WebSocketLike)
  }

  connect(): void {
    const headers: Record<string, string> = {
      ...(this.config.wsHeaders ?? {}),
    }
    if (this.config.authToken && !headers['Authorization']) {
      headers['Authorization'] = `Bearer ${this.config.authToken}`
    }

    this.ws = this.wsFactory(this.wsUrl, { headers })

    this.ws.on('open', () => {
      this.connected = true
      this.callbacks.onConnected?.()
    })

    this.ws.on('message', (raw: unknown) => {
      const text =
        typeof raw === 'string'
          ? raw
          : Buffer.isBuffer(raw)
            ? raw.toString('utf-8')
            : String(raw)
      for (const line of text.split('\n')) {
        if (!line.trim()) continue
        try {
          const parsed = jsonParse(line) as RemoteInboundMessage
          this.handleInbound(parsed)
        } catch (err) {
          logForDebugging(
            `[DirectConnect] Failed to parse inbound line: ${String(err)}`,
          )
        }
      }
    })

    this.ws.on('error', (err: unknown) => {
      const error = err instanceof Error ? err : new Error(String(err))
      this.callbacks.onError?.(error)
    })

    this.ws.on('close', () => {
      const wasConnected = this.connected
      this.connected = false
      if (wasConnected) {
        this.callbacks.onDisconnected?.()
      }
    })
  }

  private handleInbound(msg: RemoteInboundMessage): void {
    if (isControlRequest(msg)) {
      this.handleControlRequest(msg)
      return
    }
    if (isControlResponse(msg)) {
      this.callbacks.onResult?.(msg)
      return
    }
    const converted = convertSdkMessage(msg as SDKMessage)
    if (converted.type === 'message') {
      this.callbacks.onMessage(converted.message)
    }
    if (msg.type === 'result') {
      this.callbacks.onResult?.()
    }
  }

  private handleControlRequest(msg: SDKControlRequest): void {
    const { request_id, request } = msg
    if (request.subtype === 'can_use_tool') {
      const permReq: DirectConnectPermissionRequest = {
        requestId: request_id,
        toolName: request.tool_name,
        input: request.input,
        toolUseId: request.tool_use_id,
        description: request.description,
        blockedPath: request.blocked_path,
      }
      this.pendingPermissions.set(request_id, permReq)
      this.callbacks.onPermissionRequest(permReq, request_id)
      return
    }

    const unsupported: SDKControlResponse = {
      type: 'control_response',
      response: {
        subtype: 'error',
        request_id,
        error: `Unsupported DirectConnect control_request subtype: ${request.subtype}`,
      },
    }
    this.sendRaw(unsupported)
  }

  async sendMessage(content: RemoteMessageContent): Promise<boolean> {
    if (!this.ws || !this.connected) {
      return false
    }
    const userPayload = {
      type: 'user' as const,
      uuid: randomUUID(),
      session_id: this.sessionId,
      parent_tool_use_id: null,
      message: {
        role: 'user' as const,
        content,
      },
    }
    this.sendRaw(userPayload)
    return true
  }

  respondToPermissionRequest(
    requestId: string,
    result: PermissionResponsePayload,
  ): void {
    const pending = this.pendingPermissions.get(requestId)
    this.pendingPermissions.delete(requestId)

    const response: SDKControlResponse =
      result.behavior === 'allow'
        ? {
            type: 'control_response',
            response: {
              subtype: 'success',
              request_id: requestId,
              response: {
                behavior: 'allow',
                updatedInput: result.updatedInput ?? pending?.input ?? {},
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
    this.sendRaw(response)
  }

  sendInterrupt(): void {
    if (!this.ws || !this.connected) return
    this.sendRaw({
      type: 'control_request',
      request_id: randomUUID(),
      request: {
        subtype: 'interrupt',
      },
    })
  }

  private sendRaw(payload: unknown): void {
    if (!this.ws || !this.connected) return
    this.ws.send(jsonStringify(payload) + '\n')
  }

  isConnected(): boolean {
    return this.connected
  }

  getSessionId(): string {
    return this.sessionId
  }

  getWsUrl(): string {
    return this.wsUrl
  }

  disconnect(): void {
    this.connected = false
    this.pendingPermissions.clear()
    if (this.ws) {
      this.ws.removeAllListeners()
      this.ws.close()
      this.ws = null
    }
  }
}
