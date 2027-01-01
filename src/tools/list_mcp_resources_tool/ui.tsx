/**
 * Ink TUI renderer for `ListMcpResourcesTool`.
 */

import React from 'react'
import { ThemedText } from '../../components/design_system/themed_text.js'
import { MessageResponse } from '../../components/message_response.js'
import type { ServerResource } from '../../services/mcp/types.js'

/**
 * Renders the resource count returned by `ListMcpResourcesTool`.
 */
export function renderListMcpResourcesResult(
  resources: ServerResource[],
): React.ReactNode {
  return (
    <MessageResponse>
      <ThemedText dimColor>
        Found <ThemedText bold>{resources.length}</ThemedText> MCP{' '}
        {resources.length === 1 ? 'resource' : 'resources'}
      </ThemedText>
    </MessageResponse>
  )
}
