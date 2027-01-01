/**
 * Detailed schema and annotation inspector for a single MCP tool.
 */

import React, { useEffect, useState } from 'react'
import { FIGURES } from '../../constants/figures.js'
import { useTerminalSize } from '../../hooks/use_terminal_size.js'
import { Box } from '../../ink/components/box.js'
import { useInput } from '../../ink/hooks/use_input.js'
import { getMcpDisplayName } from '../../services/mcp/mcp_string_utils.js'
import type { AnyTool } from '../../tool.js'
import type { Tool } from '../../types/forward.js'
import { getEmptyToolPermissionContext } from '../../types/permissions.js'
import { Byline } from '../design_system/byline.js'
import { Dialog } from '../design_system/dialog.js'
import { KeyboardShortcutHint } from '../design_system/keyboard_shortcut_hint.js'
import { ThemedText } from '../design_system/themed_text.js'
import type { ServerInfo } from './types.js'

export interface McpToolDetailViewProps {
  tool: Tool
  server: ServerInfo
  onBack: () => void
}

/**
 * Displays an MCP tool's full qualified name, annotations, description, and
 * JSON Schema parameters.
 */
export function MCPToolDetailView({
  tool,
  server,
  onBack,
}: McpToolDetailViewProps): React.ReactNode {
  const { rows } = useTerminalSize()
  const anyTool = tool as unknown as AnyTool
  const [description, setDescription] = useState<string>('')
  const [scrollOffset, setScrollOffset] = useState(0)

  useEffect(() => {
    let cancelled = false
    if (typeof anyTool.description === 'function') {
      void anyTool
        .description(
          {},
          {
            getToolPermissionContext: async () => getEmptyToolPermissionContext(),
            tools: [],
            agents: [],
          },
        )
        .then(desc => {
          if (!cancelled) {
            setDescription(desc)
          }
        })
        .catch(() => {})
    }
    return () => {
      cancelled = true
    }
  }, [anyTool])

  const shortName = getMcpDisplayName(tool.name, server.name)
  const properties =
    anyTool.inputJSONSchema?.properties &&
    typeof anyTool.inputJSONSchema.properties === 'object'
      ? Object.entries(anyTool.inputJSONSchema.properties)
      : []
  const required = new Set(anyTool.inputJSONSchema?.required ?? [])
  const maxVisibleParams = Math.max(4, Math.min(12, rows - 12))
  const maxOffset = Math.max(0, properties.length - maxVisibleParams)
  const clampedOffset = Math.min(scrollOffset, maxOffset)
  const visibleProps = properties.slice(
    clampedOffset,
    clampedOffset + maxVisibleParams,
  )
  const hiddenAbove = clampedOffset
  const hiddenBelow = Math.max(
    0,
    properties.length - (clampedOffset + visibleProps.length),
  )

  useInput(
    (input, key, event) => {
      if (properties.length <= maxVisibleParams) return
      if (key.upArrow || input === 'k') {
        setScrollOffset(prev => Math.max(0, prev - 1))
        event.stopImmediatePropagation()
      } else if (key.downArrow || input === 'j') {
        setScrollOffset(prev => Math.min(maxOffset, prev + 1))
        event.stopImmediatePropagation()
      }
    },
    { isActive: properties.length > maxVisibleParams },
  )

  return (
    <Dialog
      title={shortName}
      subtitle={`${server.name} · ${tool.name}`}
      dismissOnEnter={true}
      onCancel={onBack}
      footer={
        <Byline>
          {properties.length > maxVisibleParams ? (
            <KeyboardShortcutHint shortcut="↑/↓" action="scroll" />
          ) : null}
          <KeyboardShortcutHint shortcut="Enter/Esc" action="to go back" />
        </Byline>
      }
    >
      <Box flexDirection="column" gap={1}>
        {description ? <ThemedText>{description}</ThemedText> : null}
        <Box flexDirection="column">
          <ThemedText bold>Parameters ({properties.length}):</ThemedText>
          {properties.length === 0 ? (
            <ThemedText dimColor>None</ThemedText>
          ) : (
            <>
              {hiddenAbove > 0 ? (
                <ThemedText dimColor>
                  {FIGURES.arrowUp} {hiddenAbove} more above
                </ThemedText>
              ) : null}
              {visibleProps.map(([paramName, rawProp]) => {
                const prop =
                  rawProp && typeof rawProp === 'object'
                    ? (rawProp as { type?: unknown; description?: unknown })
                    : {}
                const typeLabel =
                  typeof prop.type === 'string' ? prop.type : 'unknown'
                const isReq = required.has(paramName)
                return (
                  <Box
                    key={paramName}
                    flexDirection="row"
                    flexWrap="wrap"
                    gap={1}
                  >
                    <ThemedText bold>{paramName}</ThemedText>
                    <ThemedText dimColor>
                      ({typeLabel}
                      {isReq ? ', required' : ''})
                    </ThemedText>
                    {typeof prop.description === 'string' ? (
                      <Box flexShrink={1}>
                        <ThemedText dimColor>— {prop.description}</ThemedText>
                      </Box>
                    ) : null}
                  </Box>
                )
              })}
              {hiddenBelow > 0 ? (
                <ThemedText dimColor>
                  {FIGURES.arrowDown} {hiddenBelow} more below
                </ThemedText>
              ) : null}
            </>
          )}
        </Box>
      </Box>
    </Dialog>
  )
}
