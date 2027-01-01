import { useCallback } from 'react'
import { enqueue } from '../utilities/message_queue_manager.js'

export function usePromptsFromClaudeInChrome(): {
  enqueueBrowserPrompt: (prompt: string) => void
} {
  const enqueueBrowserPrompt = useCallback((prompt: string): void => {
    const trimmed = prompt.trim()
    if (!trimmed) return
    enqueue({
      mode: 'prompt',
      value: trimmed,
    })
  }, [])

  return { enqueueBrowserPrompt }
}

export function useChromeExtensionNotification(connected: boolean): string | null {
  return connected ? 'Connected to Copilot Browser Extension' : null
}
