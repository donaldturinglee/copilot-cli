import { useEffect } from 'react'
import { useOptionalMailbox } from '../context/mailbox.js'
import { enqueuePendingNotification } from '../utilities/message_queue_manager.js'

/**
 * Bridges in-memory `<MailboxProvider>` events into the priority command queue.
 */
export function useMailboxBridge(enabled = true): void {
  const mailbox = useOptionalMailbox()
  useEffect(() => {
    if (!enabled || !mailbox) return
    const drain = () => {
      let next = mailbox.poll()
      while (next) {
        enqueuePendingNotification({
          value: next.content,
          mode: 'task-notification',
        })
        next = mailbox.poll()
      }
    }
    drain()
    return mailbox.subscribe(drain)
  }, [enabled, mailbox])
}
