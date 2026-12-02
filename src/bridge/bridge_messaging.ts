import type { Message } from '../types/message.js'
import { BoundedUuidSet, BoundedUUIDSet } from './session_id_compat.js'

export { BoundedUuidSet, BoundedUUIDSet }

/**
 * Determines whether a local REPL `Message` should be forwarded over the
 * Remote Control Bridge (filtering virtual/meta/progress noise and already-seen
 * inbound echo UUIDs).
 */
export function isEligibleBridgeMessage(
  msg: Message,
  recentInboundUuids: BoundedUuidSet,
  forwardedUuids: BoundedUuidSet,
): boolean {
  if (recentInboundUuids.has(msg.uuid) || forwardedUuids.has(msg.uuid)) {
    return false
  }
  if (msg.type === 'user') {
    if (msg.isVirtual || msg.isMeta || msg.isVisibleInTranscriptOnly) {
      return false
    }
    return true
  }
  if (msg.type === 'assistant') {
    if (msg.isVirtual) return false
    return true
  }
  if (msg.type === 'system') {
    return msg.subtype === 'compact_boundary' || msg.subtype === 'local_command'
  }
  return false
}

/**
 * Sanitizes and formats a local REPL `Message` into an Agent SDK wire event
 * suitable for session-ingress / CCR v2 bridge transport.
 */
export function toBridgeWireEvent(
  msg: Message,
  sessionId: string,
): Record<string, unknown> | null {
  if (msg.type === 'user') {
    return {
      type: 'user',
      uuid: msg.uuid,
      session_id: sessionId,
      parent_tool_use_id: msg.sourceToolUseId ?? null,
      timestamp: msg.timestamp,
      message: msg.message,
    }
  }
  if (msg.type === 'assistant') {
    return {
      type: 'assistant',
      uuid: msg.uuid,
      session_id: sessionId,
      parent_tool_use_id: null,
      timestamp: msg.timestamp,
      message: msg.message,
    }
  }
  if (msg.type === 'system' && msg.subtype === 'compact_boundary') {
    return {
      type: 'system',
      subtype: 'compact_boundary',
      uuid: msg.uuid,
      session_id: sessionId,
    }
  }
  return null
}

export function extractActivitySummaryFromMessage(
  msg: Record<string, unknown>,
): { type: 'tool_start' | 'text' | 'result' | 'error'; summary: string } | null {
  const type = msg['type']
  if (type === 'assistant') {
    const inner = msg['message'] as { content?: unknown[] } | undefined
    const blocks = Array.isArray(inner?.content) ? inner.content : []
    for (const raw of blocks) {
      if (typeof raw !== 'object' || raw === null) continue
      const block = raw as Record<string, unknown>
      if (block['type'] === 'tool_use' && typeof block['name'] === 'string') {
        return { type: 'tool_start', summary: `Using ${block['name']}` }
      }
      if (block['type'] === 'text' && typeof block['text'] === 'string') {
        const firstLine = block['text'].split('\n')[0]?.trim() ?? ''
        if (firstLine) {
          return { type: 'text', summary: firstLine.slice(0, 80) }
        }
      }
    }
  }
  if (type === 'result') {
    const isErr = Boolean(msg['is_error'])
    return {
      type: isErr ? 'error' : 'result',
      summary: isErr ? 'Turn failed' : 'Turn completed',
    }
  }
  return null
}
