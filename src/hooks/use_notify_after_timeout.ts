import { useEffect } from 'react'
import { sendNotification } from '../services/notifier.js'

export const DEFAULT_NOTIFY_IDLE_TIMEOUT_MS = 6_000

export function useNotifyAfterTimeout(
  isWaitingForUser: boolean,
  message: string,
  timeoutMs: number = DEFAULT_NOTIFY_IDLE_TIMEOUT_MS,
): void {
  useEffect(() => {
    if (!isWaitingForUser) return
    const timer = setTimeout(() => {
      void sendNotification({
        message,
        notificationType: 'idle_prompt',
      })
    }, timeoutMs)
    return () => clearTimeout(timer)
  }, [isWaitingForUser, message, timeoutMs])
}
