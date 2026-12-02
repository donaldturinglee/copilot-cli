import type {
  SDKControlPermissionRequest,
  SDKControlRequest,
  SDKControlResponse,
} from '../entrypoints/sdk/control_types.js'
import type { PermissionResult } from '../types/permissions.js'
import { randomUUID } from '../utilities/crypto.js'

export type BridgePermissionResponseHandler = (
  requestId: string,
  result: PermissionResult,
) => void

export type BridgePermissionCallbacks = {
  sendRequest: (
    toolName: string,
    input: Record<string, unknown>,
    toolUseId: string,
    options?: {
      description?: string
      blockedPath?: string
      onRemoteResolution?: (result: PermissionResult) => void
    },
  ) => string
  cancelRequest: (requestId: string) => void
  handleInboundControlResponse: (msg: SDKControlResponse) => boolean
  clearAll: () => void
}

/**
 * Coordinates race-safe tool permission prompts between the local REPL UI and
 * remote web/mobile clients connected over the REPL Bridge.
 */
export function createBridgePermissionCallbacks(
  writeControlFrame: (frame: SDKControlRequest | Record<string, unknown>) => void,
): BridgePermissionCallbacks {
  const pendingResolvers = new Map<string, (result: PermissionResult) => void>()

  return {
    sendRequest(toolName, input, toolUseId, options) {
      const requestId = randomUUID()
      if (options?.onRemoteResolution) {
        pendingResolvers.set(requestId, options.onRemoteResolution)
      }
      const permissionReq: SDKControlPermissionRequest = {
        subtype: 'can_use_tool',
        tool_name: toolName,
        input,
        tool_use_id: toolUseId,
        ...(options?.description ? { description: options.description } : {}),
        ...(options?.blockedPath ? { blocked_path: options.blockedPath } : {}),
      }
      const envelope: SDKControlRequest = {
        type: 'control_request',
        request_id: requestId,
        request: permissionReq,
      }
      writeControlFrame(envelope)
      return requestId
    },

    cancelRequest(requestId: string) {
      if (!pendingResolvers.delete(requestId)) return
      writeControlFrame({
        type: 'control_cancel_request',
        request_id: requestId,
      })
    },

    handleInboundControlResponse(msg: SDKControlResponse): boolean {
      const resp = msg.response
      const resolver = pendingResolvers.get(resp.request_id)
      if (!resolver) return false
      pendingResolvers.delete(resp.request_id)

      if (resp.subtype === 'success' && resp.response) {
        const data = resp.response
        if (data['behavior'] === 'allow') {
          resolver({
            behavior: 'allow',
            updatedInput:
              typeof data['updatedInput'] === 'object' &&
              data['updatedInput'] !== null
                ? (data['updatedInput'] as Record<string, unknown>)
                : {},
          })
          return true
        }
        if (data['behavior'] === 'deny') {
          const denyMessage =
            typeof data['message'] === 'string'
              ? data['message']
              : 'Denied from remote client'
          resolver({
            behavior: 'deny',
            message: denyMessage,
            decisionReason: { type: 'other', reason: denyMessage },
          })
          return true
        }
      }
      return false
    },

    clearAll() {
      pendingResolvers.clear()
    },
  }
}
