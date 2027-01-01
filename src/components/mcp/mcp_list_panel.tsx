/**
 * Main list panel for `/mcp` displaying configured local, remote, and
 * Agent-scoped MCP servers with live connection badges.
 */

import React from 'react'
import { Box } from '../../ink/components/box.js'
import type { McpConfigWarning } from '../../services/mcp/types.js'
import { getServerStatusIndicator } from '../../services/mcp/utils.js'
import type { CommandResultDisplay } from '../../types/command.js'
import { Select } from '../custom_select/select.js'
import { Dialog } from '../design_system/dialog.js'
import { ThemedText } from '../design_system/themed_text.js'
import { McpParsingWarnings } from './mcp_parsing_warnings.js'
import type { AgentMcpServerInfo, McpPanelTab, ServerInfo } from './types.js'

export interface McpListPanelProps {
  servers: readonly ServerInfo[]
  agentServers: readonly AgentMcpServerInfo[]
  warnings?: readonly McpConfigWarning[]
  onSelectServer: (server: ServerInfo) => void
  onSelectAgentServer: (agentServer: AgentMcpServerInfo) => void
  onComplete: (
    result?: string,
    options?: { display?: CommandResultDisplay },
  ) => void
  defaultTab?: McpPanelTab
}

/**
 * Renders the selectable list of MCP servers and agent MCP servers.
 */
export function MCPListPanel({
  servers,
  agentServers,
  warnings = [],
  onSelectServer,
  onSelectAgentServer,
  onComplete,
  defaultTab,
}: McpListPanelProps): React.ReactNode {
  const options = [
    ...servers.map((srv, idx) => {
      const status = getServerStatusIndicator(srv.client.type)
      const transportLabel =
        srv.transport === 'claudeai-proxy' ? 'remote-proxy' : srv.transport
      return {
        label: `${status.symbol} ${srv.name} (${transportLabel} · ${srv.scope} · ${status.label})`,
        value: `srv:${idx}`,
      }
    }),
    ...agentServers.map((ag, idx) => ({
      label: `Agent ${ag.agentName} → ${ag.serverName}`,
      value: `agent:${idx}`,
    })),
  ]

  const defaultSelectedValue =
    defaultTab === 'Agents' && agentServers.length > 0
      ? 'agent:0'
      : defaultTab === 'Remote'
        ? (() => {
            const remoteIdx = servers.findIndex(s => s.transport !== 'stdio')
            return remoteIdx >= 0 ? `srv:${remoteIdx}` : options[0]?.value
          })()
        : options[0]?.value

  return (
    <Dialog
      title="Manage MCP Servers"
      subtitle={`${servers.length} server(s)`}
      dismissOnEnter={options.length === 0}
      onCancel={() => onComplete()}
    >
      <Box flexDirection="column" gap={1}>
        {warnings.length > 0 ? (
          <McpParsingWarnings warnings={warnings} />
        ) : null}
        {options.length === 0 ? (
          <ThemedText dimColor>No MCP servers configured.</ThemedText>
        ) : (
          <Select
            defaultValue={defaultSelectedValue}
            options={options}
            onChange={val => {
              if (val.startsWith('srv:')) {
                const picked = servers[Number(val.slice(4))]
                if (picked) {
                  onSelectServer(picked)
                }
              } else if (val.startsWith('agent:')) {
                const picked = agentServers[Number(val.slice(6))]
                if (picked) {
                  onSelectAgentServer(picked)
                }
              }
            }}
            onCancel={() => onComplete()}
          />
        )}
      </Box>
    </Dialog>
  )
}
