/**
 * Transforms SDK messages for streamlined output mode (`COPILOT_CLI_STREAMLINED_OUTPUT`).
 */

import type { SDKAssistantMessage } from '../entrypoints/agent_sdk_types.js'
import type { StdoutMessage } from '../entrypoints/sdk/control_types.js'
import { extractTextContent } from './messages.js'
import { capitalize } from './string_utils.js'

type ToolCounts = {
  searches: number
  reads: number
  writes: number
  commands: number
  other: number
}

const SEARCH_TOOLS = ['Grep', 'Glob', 'WebSearch', 'LSP']
const READ_TOOLS = ['Read', 'ListMcpResourcesTool']
const WRITE_TOOLS = ['Write', 'Edit', 'NotebookEdit']
const COMMAND_TOOLS = ['Bash', 'PowerShell', 'Tmux', 'TaskStop']

function categorizeToolName(toolName: string): keyof ToolCounts {
  if (SEARCH_TOOLS.some(t => toolName.startsWith(t))) return 'searches'
  if (READ_TOOLS.some(t => toolName.startsWith(t))) return 'reads'
  if (WRITE_TOOLS.some(t => toolName.startsWith(t))) return 'writes'
  if (COMMAND_TOOLS.some(t => toolName.startsWith(t))) return 'commands'
  return 'other'
}

function createEmptyToolCounts(): ToolCounts {
  return {
    searches: 0,
    reads: 0,
    writes: 0,
    commands: 0,
    other: 0,
  }
}

function getToolSummaryText(counts: ToolCounts): string | undefined {
  const parts: string[] = []
  if (counts.searches > 0) {
    parts.push(
      `searched ${counts.searches} ${counts.searches === 1 ? 'pattern' : 'patterns'}`,
    )
  }
  if (counts.reads > 0) {
    parts.push(`read ${counts.reads} ${counts.reads === 1 ? 'file' : 'files'}`)
  }
  if (counts.writes > 0) {
    parts.push(
      `wrote ${counts.writes} ${counts.writes === 1 ? 'file' : 'files'}`,
    )
  }
  if (counts.commands > 0) {
    parts.push(
      `ran ${counts.commands} ${counts.commands === 1 ? 'command' : 'commands'}`,
    )
  }
  if (counts.other > 0) {
    parts.push(`${counts.other} other ${counts.other === 1 ? 'tool' : 'tools'}`)
  }
  if (parts.length === 0) {
    return undefined
  }
  return capitalize(parts.join(', '))
}

function accumulateToolUses(
  message: SDKAssistantMessage,
  counts: ToolCounts,
): void {
  const content = message.message.content
  if (!Array.isArray(content)) {
    return
  }
  for (const block of content) {
    if (block.type === 'tool_use' && 'name' in block) {
      const category = categorizeToolName(String(block.name))
      counts[category]++
    }
  }
}

export function createStreamlinedTransformer(): (
  message: StdoutMessage,
) => StdoutMessage | null {
  let cumulativeCounts = createEmptyToolCounts()

  return function transformToStreamlined(
    message: StdoutMessage,
  ): StdoutMessage | null {
    switch (message.type) {
      case 'assistant': {
        const content = message.message.content
        const text = Array.isArray(content)
          ? extractTextContent(content, '\n').trim()
          : ''

        accumulateToolUses(message, cumulativeCounts)

        if (text.length > 0) {
          cumulativeCounts = createEmptyToolCounts()
          return {
            type: 'streamlined_text',
            text,
            session_id: message.session_id,
            uuid: String(message.uuid),
          }
        }

        const toolSummary = getToolSummaryText(cumulativeCounts)
        if (!toolSummary) {
          return null
        }

        return {
          type: 'streamlined_tool_use_summary',
          tool_summary: toolSummary,
          session_id: message.session_id,
          uuid: String(message.uuid),
        }
      }

      case 'result':
        return message

      default:
        return null
    }
  }
}

export function shouldIncludeInStreamlined(message: StdoutMessage): boolean {
  return message.type === 'assistant' || message.type === 'result'
}
