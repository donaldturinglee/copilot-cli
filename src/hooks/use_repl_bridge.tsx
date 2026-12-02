import { useCallback, useEffect, useRef, useState } from 'react'
import { shouldAutoEnableReplBridge } from '../bridge/bridge_enabled.js'
import {
  initReplBridge,
  type InitBridgeOptions,
} from '../bridge/init_repl_bridge.js'
import type { ReplBridgeHandle } from '../bridge/repl_bridge.js'
import { setReplBridgeHandle } from '../bridge/repl_bridge_handle.js'
import type { BridgeState } from '../bridge/types.js'
import type { Message } from '../types/message.js'

export type UseReplBridgeOptions = Omit<InitBridgeOptions, 'onStateChange'> & {
  enabled?: boolean
  messages?: Message[]
}

export type UseReplBridgeResult = {
  state: BridgeState | 'disconnected'
  detail: string | undefined
  sessionId: string | undefined
  environmentId: string | undefined
  connect: (name?: string) => Promise<boolean>
  disconnect: () => Promise<void>
}

export function useReplBridge(
  options: UseReplBridgeOptions = {},
): UseReplBridgeResult {
  const [state, setState] = useState<BridgeState | 'disconnected'>(
    'disconnected',
  )
  const [detail, setDetail] = useState<string | undefined>(undefined)
  const handleRef = useRef<ReplBridgeHandle | null>(null)
  const flushedUuidsRef = useRef<Set<string>>(new Set())

  const connect = useCallback(
    async (name?: string): Promise<boolean> => {
      if (handleRef.current) return true
      const handle = await initReplBridge({
        ...options,
        initialName: name ?? options.initialName,
        initialMessages: options.messages ?? options.initialMessages,
        previouslyFlushedUUIDs: flushedUuidsRef.current,
        onStateChange: (nextState, nextDetail) => {
          setState(nextState)
          setDetail(nextDetail)
        },
      })
      if (!handle) {
        return false
      }
      handleRef.current = handle
      setReplBridgeHandle(handle)
      return true
    },
    [options],
  )

  const disconnect = useCallback(async (): Promise<void> => {
    const h = handleRef.current
    handleRef.current = null
    setReplBridgeHandle(null)
    setState('disconnected')
    setDetail(undefined)
    if (h) {
      await h.teardown()
    }
  }, [])

  useEffect(() => {
    const autoStart = options.enabled ?? shouldAutoEnableReplBridge()
    if (autoStart) {
      void connect()
    }
    return () => {
      const h = handleRef.current
      handleRef.current = null
      setReplBridgeHandle(null)
      if (h) {
        void h.teardown()
      }
    }
  }, [])

  useEffect(() => {
    if (handleRef.current && options.messages && options.messages.length > 0) {
      handleRef.current.writeMessages(options.messages)
    }
  }, [options.messages])

  return {
    state,
    detail,
    sessionId: handleRef.current?.bridgeSessionId,
    environmentId: handleRef.current?.environmentId,
    connect,
    disconnect,
  }
}
