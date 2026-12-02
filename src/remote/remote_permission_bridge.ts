import type { BetaContentBlock } from '@anthropic-ai/sdk/resources/beta/messages/messages.mjs'
import type { ToolUseContext } from '../tool.js'
import type { AssistantMessage } from '../types/message.js'
import type { PermissionResult } from '../types/permissions.js'
import { createAssistantMessage } from '../utilities/messages.js'

export type PendingPermissionRequest = {
  requestId: string
  toolName: string
  input: Record<string, unknown>
  toolUseId: string
  description?: string
  permissionSuggestions?: unknown[]
  blockedPath?: string
}

/**
 * Builds a synthetic `AssistantMessage` containing a `tool_use` content block
 * so the local REPL permission UI can render a remote `can_use_tool` request.
 */
export function createSyntheticAssistantMessage(
  request: PendingPermissionRequest,
  toolUseId: string,
): AssistantMessage {
  const toolUseBlock: BetaContentBlock = {
    type: 'tool_use',
    id: toolUseId,
    name: request.toolName,
    input: request.input,
  }
  return createAssistantMessage({
    content: [toolUseBlock],
  })
}

export type RemoteToolStub = {
  name: string
  isMcp: boolean
  userFacingName: () => string
  inputSchema: {
    parse: (val: unknown) => Record<string, unknown>
    safeParse: (val: unknown) => {
      success: true
      data: Record<string, unknown>
    }
  }
  isEnabled: () => boolean
  isConcurrencySafe: () => boolean
  isReadOnly: () => boolean
  isDestructive: () => boolean
  checkPermissions: (
    input: Record<string, unknown>,
    _context: ToolUseContext,
  ) => Promise<PermissionResult>
  description: () => Promise<string>
  prompt: () => Promise<string>
  renderToolUseMessage: (input: Record<string, unknown>) => string
}

/**
 * Creates a lightweight tool stub for tools installed on the remote worker
 * that are not registered in the local CLI's tool registry.
 */
export function createToolStub(toolName: string): RemoteToolStub {
  const isMcp = toolName.startsWith('mcp__')
  return {
    name: toolName,
    isMcp,
    userFacingName: () => toolName,
    inputSchema: {
      parse: (val: unknown): Record<string, unknown> =>
        typeof val === 'object' && val !== null
          ? (val as Record<string, unknown>)
          : {},
      safeParse: (val: unknown) => ({
        success: true as const,
        data:
          typeof val === 'object' && val !== null
            ? (val as Record<string, unknown>)
            : {},
      }),
    },
    isEnabled: () => true,
    isConcurrencySafe: () => false,
    isReadOnly: () => false,
    isDestructive: () => false,
    checkPermissions: async (
      input: Record<string, unknown>,
    ): Promise<PermissionResult> => ({
      behavior: 'allow',
      updatedInput: input,
    }),
    description: async () => `Remote tool: ${toolName}`,
    prompt: async () => '',
    renderToolUseMessage: (input: Record<string, unknown>) => {
      const keys = Object.keys(input)
      if (keys.length === 0) return ''
      if (keys.length === 1 && keys[0]) {
        const val = input[keys[0]]
        if (typeof val === 'string') return val.slice(0, 100)
      }
      return `${keys.length} ${keys.length === 1 ? 'parameter' : 'parameters'}`
    },
  }
}
