import type { BetaRawMessageStreamEvent } from '@anthropic-ai/sdk/resources/beta/messages/messages.mjs'
import type { MessageParam } from '@anthropic-ai/sdk/resources/messages.mjs'
import type { UUID } from 'crypto'
import type {
  SDKControlRequest,
  SDKControlResponse,
} from '../entrypoints/sdk/control_types.js'
import type {
  SDKAssistantMessage,
  SDKMessage,
  SDKResultMessage,
  SDKUserMessage,
} from '../entrypoints/sdk/core_types.js'
import type { AssistantMessage, Message } from '../types/message.js'
import { randomUUID } from '../utilities/crypto.js'
import {
  createSystemMessage,
  createUserMessage,
} from '../utilities/messages.js'

export type RemoteInboundMessage =
  | SDKMessage
  | SDKControlRequest
  | SDKControlResponse

export type ConversionResult =
  | { type: 'message'; message: Message }
  | { type: 'stream_event'; event: BetaRawMessageStreamEvent }
  | { type: 'ignored' }

export function isControlRequest(
  msg: RemoteInboundMessage,
): msg is SDKControlRequest {
  return msg.type === 'control_request'
}

export function isControlResponse(
  msg: RemoteInboundMessage,
): msg is SDKControlResponse {
  return msg.type === 'control_response'
}

export function isResultMessage(
  msg: RemoteInboundMessage,
): msg is SDKResultMessage {
  return msg.type === 'result'
}

export function extractResultError(msg: SDKResultMessage): string | null {
  if (msg.subtype === 'success') {
    return null
  }
  if ('errors' in msg && Array.isArray(msg.errors) && msg.errors.length > 0) {
    return msg.errors.join('; ')
  }
  return `Remote execution ended with ${msg.subtype}`
}

function adaptAssistantMessage(msg: SDKAssistantMessage): AssistantMessage {
  return {
    type: 'assistant',
    message: msg.message as unknown as AssistantMessage['message'],
    requestId: undefined,
    uuid: (msg.uuid as UUID | undefined) ?? randomUUID(),
    timestamp: new Date().toISOString(),
    ...(msg.error ? { error: msg.error } : {}),
  }
}

/**
 * Converts an incoming Agent SDK wire message from a remote session or
 * DirectConnect server into a local REPL `Message` or stream event.
 */
export function convertSdkMessage(msg: SDKMessage): ConversionResult {
  switch (msg.type) {
    case 'assistant': {
      return {
        type: 'message',
        message: adaptAssistantMessage(msg),
      }
    }

    case 'user': {
      const userWire = msg as SDKUserMessage
      const param = userWire.message as MessageParam | undefined
      const content = param?.content ?? ''
      const userMsg = createUserMessage({
        content,
        uuid: (userWire.uuid as UUID | undefined) ?? randomUUID(),
        ...(userWire.isSynthetic ? { isMeta: true } : {}),
        ...(userWire.tool_use_result !== undefined
          ? { toolUseResult: userWire.tool_use_result }
          : {}),
      })
      return { type: 'message', message: userMsg }
    }

    case 'stream_event': {
      return {
        type: 'stream_event',
        event: msg.event as unknown as BetaRawMessageStreamEvent,
      }
    }

    case 'result': {
      const errText = extractResultError(msg)
      if (errText) {
        return {
          type: 'message',
          message: createSystemMessage(errText, 'warning'),
        }
      }
      return { type: 'ignored' }
    }

    case 'system': {
      if (msg.subtype === 'compact_boundary') {
        return {
          type: 'message',
          message: createSystemMessage('Conversation compacted remotely', 'info'),
        }
      }
      if (msg.subtype === 'api_retry') {
        return {
          type: 'message',
          message: createSystemMessage(
            `Remote API retry (${msg.attempt}/${msg.max_retries})`,
            'info',
          ),
        }
      }
      return { type: 'ignored' }
    }

    default:
      return { type: 'ignored' }
  }
}

export { convertSdkMessage as convertSDKMessage }
