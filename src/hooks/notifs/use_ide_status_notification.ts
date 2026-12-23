import { useEffect, useMemo, useRef } from 'react'
import { useNotifications } from '../../context/notifications.js'
import { useAppState } from '../../state/app_state.js'
import type { McpServerConnection } from '../../types/forward.js'

export type IdeConnectionSnapshot = {
  id: string
  ideName: string
  connected: boolean
}

export type UseIdeStatusNotificationOptions = {
  connected?: boolean
  ideName?: string
  bridges?: readonly IdeConnectionSnapshot[]
}

function extractIdeSnapshotsFromMcp(
  clients: readonly McpServerConnection[],
): IdeConnectionSnapshot[] {
  const snapshots: IdeConnectionSnapshot[] = []
  for (const client of clients) {
    const cfg = client.config
    const isIdeClient =
      cfg?.type === 'sse-ide' ||
      cfg?.type === 'ws-ide' ||
      client.name === 'ide' ||
      client.name.endsWith('-ide')
    if (!isIdeClient) continue

    const ideName =
      cfg && 'ideName' in cfg && typeof cfg.ideName === 'string'
        ? cfg.ideName
        : client.name
    snapshots.push({
      id: client.name,
      ideName,
      connected: client.type === 'connected',
    })
  }
  return snapshots
}

/**
 * Monitors IDE bridge connection and disconnection transitions, pushing
 * deduplicated notifications on state changes.
 */
export function useIdeStatusNotification(
  options?: UseIdeStatusNotificationOptions,
): void {
  const { addNotification } = useNotifications()
  const mcpClients = useAppState(s => s.mcp.clients)
  const prevConnectedMapRef = useRef<Map<string, { connected: boolean; ideName: string }>>(
    new Map(),
  )

  const bridges: readonly IdeConnectionSnapshot[] = useMemo(() => {
    if (options?.bridges) {
      return options.bridges
    }
    if (options?.connected !== undefined) {
      const name = options.ideName ?? 'IDE'
      return [{ id: name, ideName: name, connected: options.connected }]
    }
    return extractIdeSnapshotsFromMcp(mcpClients)
  }, [mcpClients, options?.bridges, options?.connected, options?.ideName])

  useEffect(() => {
    const prevMap = prevConnectedMapRef.current
    const activeIds = new Set<string>()

    for (const bridge of bridges) {
      activeIds.add(bridge.id)
      const prev = prevMap.get(bridge.id)
      if (prev?.connected === bridge.connected) {
        continue
      }
      prevMap.set(bridge.id, {
        connected: bridge.connected,
        ideName: bridge.ideName,
      })

      if (bridge.connected) {
        addNotification({
          key: `ide-connected-${bridge.id}`,
          invalidates: [`ide-disconnected-${bridge.id}`],
          text: `Connected to ${bridge.ideName}`,
          color: 'ide',
          priority: 'low',
          timeoutMs: 4000,
        })
      } else if (prev?.connected === true) {
        addNotification({
          key: `ide-disconnected-${bridge.id}`,
          invalidates: [`ide-connected-${bridge.id}`],
          text: `Disconnected from ${bridge.ideName}`,
          color: 'warning',
          priority: 'medium',
          timeoutMs: 5000,
        })
      }
    }

    for (const [id, prev] of prevMap.entries()) {
      if (!activeIds.has(id) && prev.connected) {
        prevMap.set(id, { connected: false, ideName: prev.ideName })
        addNotification({
          key: `ide-disconnected-${id}`,
          invalidates: [`ide-connected-${id}`],
          text: `Disconnected from ${prev.ideName}`,
          color: 'warning',
          priority: 'medium',
          timeoutMs: 5000,
        })
      }
    }
  }, [bridges, addNotification])
}
