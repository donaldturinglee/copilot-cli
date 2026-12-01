import { useEffect } from 'react'
import { TEAMMATE_MESSAGE_TAG } from '../constants/xml.js'
import type { SetAppState } from '../task.js'
import { enqueuePendingNotification } from '../utilities/message_queue_manager.js'
import { TEAM_LEAD_NAME } from '../utilities/swarm/constants.js'
import { getAgentName, getTeamName } from '../utilities/teammate.js'
import {
  markMessagesAsRead,
  readUnreadMessages,
} from '../utilities/teammate_mailbox.js'

/**
 * Polls the current agent/leader file-based inbox (`~/.copilot/teams/<team>/inboxes/<agent>.json`),
 * marks unread messages as read, updates `AppState.inbox`, and enqueues `<teammate-message>` notifications.
 */
export function useInboxPoller(
  setAppState: SetAppState,
  options?: {
    enabled?: boolean
    agentName?: string
    teamName?: string
    intervalMs?: number
  },
): void {
  const enabled = options?.enabled ?? true
  const explicitAgent = options?.agentName
  const explicitTeam = options?.teamName
  const intervalMs = options?.intervalMs ?? 1000

  useEffect(() => {
    if (!enabled) return
    let busy = false
    const poll = async () => {
      if (busy) return
      const activeTeam = explicitTeam ?? getTeamName()
      if (!activeTeam) return
      const recipient = explicitAgent ?? getAgentName() ?? TEAM_LEAD_NAME
      busy = true
      try {
        const unread = await readUnreadMessages(recipient, activeTeam)
        if (unread.length === 0) return
        await markMessagesAsRead(recipient, activeTeam)
        setAppState(prev => ({
          ...prev,
          inbox: {
            messages: [
              ...prev.inbox.messages,
              ...unread.map((m, idx) => ({
                id: `${m.timestamp}-${idx}`,
                from: m.from,
                text: m.text,
                timestamp: m.timestamp,
                status: 'processed' as const,
                color: m.color,
                summary: m.summary,
              })),
            ],
          },
        }))
        for (const msg of unread) {
          const summaryAttr = msg.summary ? ` summary="${msg.summary}"` : ''
          const xml = `<${TEAMMATE_MESSAGE_TAG} teammate_id="${msg.from}"${summaryAttr}>\n${msg.text}\n</${TEAMMATE_MESSAGE_TAG}>`
          enqueuePendingNotification({ value: xml, mode: 'task-notification' })
        }
      } catch {
        // Ignore transient fs contentions
      } finally {
        busy = false
      }
    }
    const timer = setInterval(() => void poll(), intervalMs)
    timer.unref?.()
    return () => clearInterval(timer)
  }, [enabled, explicitAgent, explicitTeam, intervalMs, setAppState])
}
