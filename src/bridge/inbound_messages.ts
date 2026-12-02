import type { ContentBlockParam } from '@anthropic-ai/sdk/resources/messages.mjs'
import {
  convertInboundAttachmentsToBlocks,
  type InboundBridgeAttachment,
} from './inbound_attachments.js'

export type ParsedInboundPrompt = {
  uuid?: string
  content: string | ContentBlockParam[]
  sessionId?: string
}

/**
 * Extracts normalized prompt content and UUID from an inbound bridge SDK user
 * frame so the REPL can enqueue it without echoing it back to the sender.
 */
export function parseInboundBridgeUserMessage(
  frame: Record<string, unknown>,
): ParsedInboundPrompt | null {
  const type = frame['type']
  if (type !== 'user') return null

  const uuid = typeof frame['uuid'] === 'string' ? frame['uuid'] : undefined
  const sessionId =
    typeof frame['session_id'] === 'string' ? frame['session_id'] : undefined
  const msg = frame['message'] as
    | { role?: string; content?: unknown }
    | undefined
  if (!msg) return null

  const rawAttachments = Array.isArray(frame['attachments'])
    ? (frame['attachments'] as InboundBridgeAttachment[])
    : []
  const attachmentBlocks =
    rawAttachments.length > 0
      ? convertInboundAttachmentsToBlocks(rawAttachments)
      : []

  if (typeof msg.content === 'string') {
    if (attachmentBlocks.length === 0) {
      return msg.content.trim().length > 0
        ? { uuid, content: msg.content, sessionId }
        : null
    }
    const blocks: ContentBlockParam[] = [
      ...(msg.content.trim().length > 0
        ? [{ type: 'text' as const, text: msg.content }]
        : []),
      ...attachmentBlocks,
    ]
    return blocks.length > 0 ? { uuid, content: blocks, sessionId } : null
  }

  if (Array.isArray(msg.content)) {
    const combined = [
      ...(msg.content as ContentBlockParam[]),
      ...attachmentBlocks,
    ]
    return combined.length > 0 ? { uuid, content: combined, sessionId } : null
  }

  return null
}
