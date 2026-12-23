import { useEffect, useRef } from 'react'
import { useNotifications } from '../../context/notifications.js'
import { useAppState } from '../../state/app_state.js'
import type { McpServerConfig } from '../../types/forward.js'

export type McpConnectivityClientState =
  | 'connected'
  | 'failed'
  | 'disconnected'
  | 'needs-auth'
  | 'pending'
  | 'disabled'

export type McpConnectivityClientSnapshot = {
  name: string
  type: McpConnectivityClientState
  error?: string
  config?: McpServerConfig
}

export type UseMcpConnectivityNotificationOptions = {
  clients?: readonly McpConnectivityClientSnapshot[]
}

function isIdeTransportConfig(config?: McpServerConfig): boolean {
  return config?.type === 'sse-ide' || config?.type === 'ws-ide'
}

/**
 * Monitors MCP client states (`failed` / `disconnected` / `needs-auth` / recovered)
 * and pushes deduplicated notifications via `useNotifications()`.
 */
export function useMcpConnectivityNotification(
  options?: UseMcpConnectivityNotificationOptions,
): void {
  const { addNotification } = useNotifications()
  const storeClients = useAppState(s => s.mcp.clients)
  const prevStateByServerRef = useRef<Map<string, McpConnectivityClientState>>(
    new Map(),
  )

  const clients: readonly McpConnectivityClientSnapshot[] =
    options?.clients ??
    storeClients
      .filter(c => !isIdeTransportConfig(c.config))
      .map(c => ({
        name: c.name,
        type: c.type,
        error: typeof c.error === 'string' ? c.error : undefined,
        config: c.config,
      }))

  useEffect(() => {
    const prevMap = prevStateByServerRef.current

    for (const client of clients) {
      const prev = prevMap.get(client.name)
      if (prev === client.type) {
        continue
      }
      prevMap.set(client.name, client.type)

      const failKey = `mcp-status-${client.name}-failed`
      const discKey = `mcp-status-${client.name}-disconnected`
      const authKey = `mcp-status-${client.name}-needs-auth`
      const recKey = `mcp-status-${client.name}-recovered`

      if (client.type === 'failed') {
        const detail = client.error ? `: ${client.error}` : ' — run /mcp'
        addNotification({
          key: failKey,
          invalidates: [recKey, discKey],
          text: `MCP server "${client.name}" failed${detail}`,
          color: 'error',
          priority: 'high',
          timeoutMs: 8000,
        })
      } else if (client.type === 'disconnected') {
        addNotification({
          key: discKey,
          invalidates: [recKey],
          text: `MCP server "${client.name}" disconnected`,
          color: 'warning',
          priority: 'medium',
          timeoutMs: 6000,
        })
      } else if (client.type === 'needs-auth') {
        addNotification({
          key: authKey,
          invalidates: [recKey],
          text: `MCP server "${client.name}" requires authentication — run /mcp`,
          color: 'warning',
          priority: 'medium',
          timeoutMs: 8000,
        })
      } else if (
        client.type === 'connected' &&
        (prev === 'failed' || prev === 'disconnected' || prev === 'needs-auth')
      ) {
        addNotification({
          key: recKey,
          invalidates: [failKey, discKey, authKey],
          text: `MCP server "${client.name}" reconnected`,
          color: 'success',
          priority: 'low',
          timeoutMs: 5000,
        })
      }
    }
  }, [clients, addNotification])
}
