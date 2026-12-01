/**
 * React hook mounting and cleaning up `CronScheduler` for interactive REPL
 * sessions when scheduled tasks are enabled.
 */

import { randomUUID } from 'crypto'
import type React from 'react'
import { useEffect, useRef } from 'react'
import { useOptionalAppStateStore } from '../state/app_state.js'
import { isTerminalTaskStatus, type TaskStatus } from '../task.js'
import { isKairosCronEnabled } from '../tools/schedule_cron_tool/prompt.js'
import type { AgentId } from '../types/ids.js'
import type {
  Message,
  SystemScheduledTaskFireMessage,
} from '../types/message.js'
import { getCronJitterConfig } from '../utilities/cron_jitter_config.js'
import { createCronScheduler } from '../utilities/cron_scheduler.js'
import { removeCronTasks } from '../utilities/cron_tasks.js'
import { logForDebugging } from '../utilities/debug.js'
import { enqueuePendingNotification } from '../utilities/message_queue_manager.js'
import { WORKLOAD_CRON } from '../utilities/workload_context.js'

export type UseScheduledTasksProps = {
  isLoading?: boolean
  assistantMode?: boolean
  enabled?: boolean
  dir?: string
  setMessages?: React.Dispatch<React.SetStateAction<Message[]>>
}

/**
 * Constructs a transcript `scheduled_task_fire` system message.
 */
export function createScheduledTaskFireMessage(
  content: string,
): SystemScheduledTaskFireMessage {
  return {
    type: 'system',
    subtype: 'scheduled_task_fire',
    content,
    isMeta: false,
    timestamp: new Date().toISOString(),
    uuid: randomUUID(),
  }
}

/**
 * Formats a compact local fire timestamp (e.g. `Dec 1 9:48am`).
 */
export function formatCronFireTime(date: Date): string {
  return date
    .toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    })
    .replace(/,? at |, /, ' ')
    .replace(/ ([AP]M)/, (_match, ampm: string) => ampm.toLowerCase())
}

/**
 * Starts a `CronScheduler` for the interactive REPL session and stops it cleanly
 * on unmount or when disabled.
 */
export function useScheduledTasks({
  isLoading = false,
  assistantMode = false,
  enabled = true,
  dir,
  setMessages,
}: UseScheduledTasksProps = {}): void {
  const isLoadingRef = useRef(isLoading)
  isLoadingRef.current = isLoading

  const setMessagesRef = useRef(setMessages)
  setMessagesRef.current = setMessages

  const store = useOptionalAppStateStore()
  const storeRef = useRef(store)
  storeRef.current = store

  useEffect(() => {
    if (!enabled || !isKairosCronEnabled()) {
      return
    }

    const enqueueCronPrompt = (prompt: string, agentId?: string): void => {
      enqueuePendingNotification({
        value: prompt,
        mode: 'prompt',
        priority: 'later',
        isMeta: true,
        workload: WORKLOAD_CRON,
        ...(agentId ? { agentId: agentId as AgentId } : {}),
      })
    }

    const scheduler = createCronScheduler({
      dir,
      onFire: prompt => enqueueCronPrompt(prompt),
      onFireTask: task => {
        if (task.agentId) {
          const activeStore = storeRef.current
          if (activeStore) {
            const tasksRecord = activeStore.getState().tasks
            const matchingTask = Object.values(tasksRecord).find(t => {
              const candidate = t as unknown as {
                id: string
                status: TaskStatus
                agentId?: string
                identity?: { agentId?: string }
              }
              return (
                candidate.agentId === task.agentId ||
                candidate.identity?.agentId === task.agentId ||
                candidate.id === task.agentId
              )
            }) as { status: TaskStatus } | undefined
            if (matchingTask && isTerminalTaskStatus(matchingTask.status)) {
              logForDebugging(
                `[ScheduledTasks] teammate ${task.agentId} terminated, removing orphaned cron ${task.id}`,
              )
              void removeCronTasks([task.id], dir)
              return
            }
          }
          enqueueCronPrompt(task.prompt, task.agentId)
          return
        }

        if (setMessagesRef.current) {
          const msg = createScheduledTaskFireMessage(
            `Running scheduled task (${formatCronFireTime(new Date())})`,
          )
          setMessagesRef.current(prev => [...prev, msg])
        }
        enqueueCronPrompt(task.prompt)
      },
      isLoading: () => isLoadingRef.current,
      assistantMode,
      getJitterConfig: getCronJitterConfig,
      isKilled: () => !isKairosCronEnabled(),
    })

    scheduler.start()
    return () => {
      scheduler.stop()
    }
  }, [assistantMode, dir, enabled])
}
