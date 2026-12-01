import { useCallback, useRef } from 'react'
import type { QueryParams } from '../query.js'
import { useAppStateStore, useSetAppState } from '../state/app_state.js'
import {
  backgroundAll,
  hasForegroundTasks,
} from '../tasks/local_shell_task/local_shell_task.js'
import {
  completeMainSessionTask,
  foregroundMainSessionTask,
  registerMainSessionTask,
  startBackgroundSession,
} from '../tasks/local_main_session_task.js'
import type { AgentDescriptor } from '../tasks/types.js'
import type { Message } from '../types/message.js'

export type UseSessionBackgroundingOptions = {
  messages: readonly Message[]
  setMessages: (updater: (prev: Message[]) => Message[]) => void
  isLoading: boolean
  setIsLoading?: (loading: boolean) => void
  resetLoadingState?: () => void
  abortControllerRef?: { current: AbortController | null }
  description?: string
  queryParams?: Omit<QueryParams, 'messages'>
  agentDefinition?: AgentDescriptor
  onBackgroundQuery?: (taskId: string, signal: AbortSignal) => Promise<void>
}

export type UseSessionBackgroundingResult = {
  handleBackgroundSession: () => string | null
  foregroundBackgroundedSession: (taskId: string) => Message[] | null
}

function deriveSessionDescription(messages: readonly Message[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i]
    if (msg?.type === 'user') {
      const content = msg.message.content
      if (typeof content === 'string' && content.trim().length > 0) {
        return content.trim().slice(0, 80)
      }
      if (Array.isArray(content)) {
        for (const block of content) {
          if (
            typeof block === 'object' &&
            block !== null &&
            'type' in block &&
            block.type === 'text' &&
            'text' in block &&
            typeof block.text === 'string' &&
            block.text.trim().length > 0
          ) {
            return block.text.trim().slice(0, 80)
          }
        }
      }
    }
  }
  return 'Background session'
}

/**
 * Hook wiring `Ctrl+B` backgrounding:
 * 1. If foreground shell commands are running, moves them to background first.
 * 2. Otherwise backgrounds the active main turn into a `LocalMainSessionTaskState`
 *    while resetting foreground REPL loading state so the user can keep typing.
 */
export function useSessionBackgrounding({
  messages,
  setMessages,
  isLoading,
  setIsLoading,
  resetLoadingState,
  abortControllerRef,
  description,
  queryParams,
  agentDefinition,
  onBackgroundQuery,
}: UseSessionBackgroundingOptions): UseSessionBackgroundingResult {
  const store = useAppStateStore()
  const setAppState = useSetAppState()
  const backgroundingInFlightRef = useRef(false)

  const handleBackgroundSession = useCallback((): string | null => {
    if (hasForegroundTasks(store.getState())) {
      backgroundAll(() => store.getState(), setAppState)
      return null
    }

    if (!isLoading || backgroundingInFlightRef.current) {
      return null
    }

    backgroundingInFlightRef.current = true
    try {
      const taskDescription =
        description ?? deriveSessionDescription(messages)
      const snapshot = [...messages]
      const existingAbort = abortControllerRef?.current ?? undefined

      if (abortControllerRef) {
        abortControllerRef.current = null
      }
      resetLoadingState?.()
      setIsLoading?.(false)

      if (queryParams) {
        return startBackgroundSession({
          messages: snapshot,
          queryParams,
          description: taskDescription,
          setAppState,
          agentDefinition,
        })
      }

      const { taskId, abortSignal } = registerMainSessionTask(
        taskDescription,
        setAppState,
        agentDefinition,
        existingAbort,
      )

      if (onBackgroundQuery) {
        void onBackgroundQuery(taskId, abortSignal)
          .then(() => {
            if (!abortSignal.aborted) {
              completeMainSessionTask(taskId, true, setAppState)
            }
          })
          .catch(() => {
            if (!abortSignal.aborted) {
              completeMainSessionTask(taskId, false, setAppState)
            }
          })
      }

      return taskId
    } finally {
      backgroundingInFlightRef.current = false
    }
  }, [
    abortControllerRef,
    agentDefinition,
    description,
    isLoading,
    messages,
    onBackgroundQuery,
    queryParams,
    resetLoadingState,
    setAppState,
    setIsLoading,
    store,
  ])

  const foregroundBackgroundedSession = useCallback(
    (taskId: string): Message[] | null => {
      const restored = foregroundMainSessionTask(taskId, setAppState)
      if (restored) {
        setMessages(() => [...restored])
      }
      return restored ?? null
    },
    [setAppState, setMessages],
  )

  return {
    handleBackgroundSession,
    foregroundBackgroundedSession,
  }
}
