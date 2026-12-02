import { useCallback, useEffect, useRef, useState } from 'react'
import type { PendingPermissionRequest } from '../remote/remote_permission_bridge.js'
import {
  RemoteSessionManager,
  type RemoteSessionConfig,
  type RemoteSessionManagerDeps,
} from '../remote/remote_session_manager.js'
import type { Message } from '../types/message.js'
import type { PermissionResult } from '../types/permissions.js'
import type { RemoteMessageContent } from '../utilities/teleport/types.js'

export type UseRemoteSessionOptions = {
  config: RemoteSessionConfig | null
  deps?: RemoteSessionManagerDeps
  onMessage?: (message: Message) => void
  onComplete?: () => void
}

export type UseRemoteSessionResult = {
  isConnected: boolean
  error: Error | null
  pendingPermissions: ReadonlyMap<string, PendingPermissionRequest>
  sendMessage: (content: RemoteMessageContent) => Promise<boolean>
  respondToPermission: (requestId: string, result: PermissionResult) => void
  cancelSession: () => void
  disconnect: () => void
}

export function useRemoteSession({
  config,
  deps,
  onMessage,
  onComplete,
}: UseRemoteSessionOptions): UseRemoteSessionResult {
  const [isConnected, setIsConnected] = useState(false)
  const [error, setError] = useState<Error | null>(null)
  const [pendingPermissions, setPendingPermissions] = useState<
    Map<string, PendingPermissionRequest>
  >(new Map())
  const managerRef = useRef<RemoteSessionManager | null>(null)

  useEffect(() => {
    if (!config) {
      setIsConnected(false)
      return
    }
    const manager = new RemoteSessionManager(
      config,
      {
        onMessage: msg => onMessage?.(msg),
        onPermissionRequest: (req, reqId) => {
          setPendingPermissions(prev => {
            const next = new Map(prev)
            next.set(reqId, req)
            return next
          })
        },
        onConnected: () => {
          setIsConnected(true)
          setError(null)
        },
        onDisconnected: () => setIsConnected(false),
        onError: err => setError(err),
        onComplete: () => onComplete?.(),
      },
      deps,
    )
    managerRef.current = manager
    manager.connect()
    return () => {
      manager.disconnect()
      managerRef.current = null
      setIsConnected(false)
    }
  }, [config?.sessionId])

  const sendMessage = useCallback(
    async (content: RemoteMessageContent): Promise<boolean> => {
      if (!managerRef.current) return false
      return managerRef.current.sendMessage(content)
    },
    [],
  )

  const respondToPermission = useCallback(
    (requestId: string, result: PermissionResult): void => {
      managerRef.current?.respondToPermissionRequest(requestId, result)
      setPendingPermissions(prev => {
        if (!prev.has(requestId)) return prev
        const next = new Map(prev)
        next.delete(requestId)
        return next
      })
    },
    [],
  )

  const cancelSession = useCallback((): void => {
    managerRef.current?.cancelSession()
  }, [])

  const disconnect = useCallback((): void => {
    managerRef.current?.disconnect()
    managerRef.current = null
    setIsConnected(false)
  }, [])

  return {
    isConnected,
    error,
    pendingPermissions,
    sendMessage,
    respondToPermission,
    cancelSession,
    disconnect,
  }
}
