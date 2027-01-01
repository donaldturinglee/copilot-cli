/**
 * Ink TUI renderer for `ReadMcpResourceTool`.
 */

import React from 'react'
import { ThemedText } from '../../components/design_system/themed_text.js'
import { MessageResponse } from '../../components/message_response.js'
import type { ReadMcpResourceOutput } from './read_mcp_resource_tool.js'

/**
 * Renders a concise summary of read MCP resource items.
 */
export function renderReadMcpResourceResult(
  output: ReadMcpResourceOutput,
): React.ReactNode {
  return (
    <MessageResponse>
      <ThemedText dimColor>
        Read <ThemedText bold>{output.contents.length}</ThemedText>{' '}
        {output.contents.length === 1 ? 'item' : 'items'} from {output.server}:
        {output.uri}
      </ThemedText>
    </MessageResponse>
  )
}
