import type { ToolResultBlockParam } from '../types/llm_ir.js'
import type { Message, ProgressMessage } from '../types/message.js'

export type ToolResultLookup = {
  resolvedIds: Set<string>
  erroredIds: Set<string>
  resultsById: Map<string, ToolResultBlockParam>
  toolUseResultById?: Map<string, unknown>
  progressById?: Map<string, ProgressMessage[]>
  toolUseIds?: Set<string>
  activeToolUseId?: string | null
}

/**
 * Scan messages and index every `tool_use`, `tool_result`, structured
 * `toolUseResult`, and live `ProgressMessage` by `tool_use_id` in O(N).
 */
export function buildToolResultLookup(
  messages: readonly Message[],
): ToolResultLookup {
  const resolvedIds = new Set<string>()
  const erroredIds = new Set<string>()
  const resultsById = new Map<string, ToolResultBlockParam>()
  const toolUseResultById = new Map<string, unknown>()
  const progressById = new Map<string, ProgressMessage[]>()
  const toolUseIds = new Set<string>()
  const orderedToolUseIds: string[] = []

  for (const msg of messages) {
    if (msg.type === 'assistant') {
      const content = msg.message.content
      if (Array.isArray(content)) {
        for (const block of content) {
          if (block.type === 'tool_use' && block.id) {
            toolUseIds.add(block.id)
            orderedToolUseIds.push(block.id)
          }
        }
      }
      continue
    }

    if (msg.type === 'progress') {
      if (msg.toolUseId) {
        const list = progressById.get(msg.toolUseId)
        if (list) {
          list.push(msg)
        } else {
          progressById.set(msg.toolUseId, [msg])
        }
      }
      continue
    }

    if (msg.type !== 'user') continue
    const content = msg.message.content
    if (!Array.isArray(content)) continue
    for (const block of content) {
      if (block.type === 'tool_result') {
        resolvedIds.add(block.tool_use_id)
        resultsById.set(block.tool_use_id, block)
        if (msg.toolUseResult !== undefined) {
          toolUseResultById.set(block.tool_use_id, msg.toolUseResult)
        }
        if (block.is_error) {
          erroredIds.add(block.tool_use_id)
        }
      }
    }
  }

  let activeToolUseId: string | null = null
  for (const id of orderedToolUseIds) {
    if (!resolvedIds.has(id)) {
      activeToolUseId = id
      break
    }
  }

  return {
    resolvedIds,
    erroredIds,
    resultsById,
    toolUseResultById,
    progressById,
    toolUseIds,
    activeToolUseId,
  }
}

export function isToolResultOnlyUserMessage(msg: Message): boolean {
  if (msg.type !== 'user') return false
  const content = msg.message.content
  if (!Array.isArray(content) || content.length === 0) return false
  return content.every(b => b.type === 'tool_result')
}
