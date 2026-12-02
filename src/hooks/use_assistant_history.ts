import { useCallback, useState } from 'react'
import type { Message } from '../types/message.js'
import { errorMessage } from '../utilities/errors.js'
import { fetchRemoteSessionEvents } from '../utilities/teleport/api.js'
import { hydrateRemoteSessionTranscript } from '../utilities/teleport/session_hydration.js'

export type UseAssistantHistoryResult = {
  history: Message[]
  isLoading: boolean
  error: string | null
  loadHistory: (sessionId: string, baseUrl?: string) => Promise<Message[]>
}

export function useAssistantHistory(): UseAssistantHistoryResult {
  const [history, setHistory] = useState<Message[]>([])
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const loadHistory = useCallback(
    async (sessionId: string, baseUrl?: string): Promise<Message[]> => {
      setIsLoading(true)
      setError(null)
      try {
        const resp = await fetchRemoteSessionEvents(sessionId, { baseUrl })
        const hydrated = hydrateRemoteSessionTranscript(resp.data)
        setHistory(hydrated)
        return hydrated
      } catch (err) {
        setError(errorMessage(err))
        return []
      } finally {
        setIsLoading(false)
      }
    },
    [],
  )

  return {
    history,
    isLoading,
    error,
    loadHistory,
  }
}
