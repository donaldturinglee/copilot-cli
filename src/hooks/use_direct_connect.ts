import { useCallback, useEffect, useRef, useState } from 'react'
import {
  type DirectConnectConfig,
  type DirectConnectPermissionRequest,
  DirectConnectSessionManager,
} from '../server/direct_connect_manager.js'
import type { Message } from '../types/message.js'
import type { PermissionResult } from '../types/permissions.js'

export type UseDirectConnectOptions = {
  config: DirectConnectConfig | null
  wsUrl?: string
  onMessage?: (message: Message) => void
  onPermissionRequest?: (
    request: DirectConnectPermissionRequest,
    requestId: string,
  ) => void
}

export type UseDirectConnectResult = {
  isConnected: boolean
  disconnectReason: string | null
  sendMessage: (content: string) => Promise<boolean>
  respondToPermission: (requestId: string, result: PermissionResult) => void
  interrupt: () => void
  disconnect: () => void
}

export function useDirectConnect({
  config,
  wsUrl,
  onMessage,
  onPermissionRequest,
}: UseDirectConnectOptions): UseDirectConnectResult {
  const [isConnected, setIsConnected] = useState(false)
  const [disconnectReason, setDisconnectReason] = useState<string | null>(null)
  const managerRef = useRef<DirectConnectSessionManager | null>(null)

  useEffect(() => {
    if (!config) {
      setIsConnected(false)
      return
    }
    const manager = new DirectConnectSessionManager(config, wsUrl, {
      onMessage: msg => onMessage?.(msg),
      onPermissionRequest: (req, id) => onPermissionRequest?.(req, id),
      onConnected: () => {
        setIsConnected(true)
        setDisconnectReason(null)
      },
      onDisconnected: () => {
        setIsConnected(false)
        setDisconnectReason('disconnected')
      },
    })
    managerRef.current = manager
    manager.connect()
    return () => {
      manager.disconnect()
      managerRef.current = null
      setIsConnected(false)
    }
  }, [config?.serverUrl, config?.sessionId, wsUrl])

  const sendMessage = useCallback(async (content: string): Promise<boolean> => {
    if (!managerRef.current) return false
    return managerRef.current.sendMessage(content)
  }, [])

  const respondToPermission = useCallback(
    (requestId: string, result: PermissionResult): void => {
      managerRef.current?.respondToPermissionRequest(requestId, result)
    },
    [],
  )

  const interrupt = useCallback((): void => {
    void managerRef.current?.sendInterrupt()
  }, [])

  const disconnect = useCallback((): void => {
    managerRef.current?.disconnect()
    managerRef.current = null
    setIsConnected(false)
  }, [])

  return {
    isConnected,
    disconnectReason,
    sendMessage,
    respondToPermission,
    interrupt,
    disconnect,
  }
}
