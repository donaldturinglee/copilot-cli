/**
 * `LocalMainSessionTask` — handles backgrounding the main session query (`Ctrl+B`),
 * streaming live sidechain transcript updates,foregrounding back into the REPL,
 * completion notifications via `notifyTaskTerminalOnce`, and kill support.
 */

import type { UUID } from 'crypto'
import { randomBytes } from 'crypto'
import type { QueryParams } from '../query.js'
import { roughTokenCountEstimation } from '../services/token_estimation.js'
import {
  createTaskStateBase,
  type SetAppState,
  type Task,
} from '../task.js'
import { asAgentId } from '../types/ids.js'
import type { Message } from '../types/message.js'
import { createAbortController } from '../utilities/abort_controller.js'
import { registerCleanup } from '../utilities/cleanup_registry.js'
import { logForDebugging } from '../utilities/debug.js'
import { logError } from '../utilities/log.js'
import { emitTaskTerminatedSdk } from '../utilities/sdk_event_queue.js'
import {
  getAgentTranscriptPath,
  recordTranscript,
} from '../utilities/session_storage.js'
import {
  evictTaskOutput,
  initTaskOutputAsSymlink,
} from '../utilities/task/disk_output.js'
import {
  notifyTaskTerminalOnce,
  registerTask,
  updateTaskState,
} from '../utilities/task/framework.js'
import type {
  AgentDescriptor,
  LocalMainSessionTaskState,
  ToolActivity,
} from './types.js'

export type { LocalMainSessionTaskState }

const DEFAULT_MAIN_SESSION_AGENT: AgentDescriptor = {
  agentType: 'main-session',
  whenToUse: 'Main session query',
  source: 'userSettings',
  getSystemPrompt: () => '',
}

const TASK_ID_ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz'
const MAX_RECENT_ACTIVITIES = 5

function generateMainSessionTaskId(): string {
  const bytes = randomBytes(8)
  let id = 's'
  for (let i = 0; i < 8; i++) {
    id += TASK_ID_ALPHABET[bytes[i]! % TASK_ID_ALPHABET.length]
  }
  return id
}

/**
 * Registers a backgrounded main session task when the user backgrounds the
 * active query (`Ctrl+B` double-press).
 */
export function registerMainSessionTask(
  description: string,
  setAppState: SetAppState,
  mainThreadAgentDefinition?: AgentDescriptor,
  existingAbortController?: AbortController,
): { taskId: string; abortSignal: AbortSignal } {
  const taskId = generateMainSessionTaskId()

  void initTaskOutputAsSymlink(
    taskId,
    getAgentTranscriptPath(asAgentId(taskId)),
  )

  const abortController = existingAbortController ?? createAbortController()

  const unregisterCleanup = registerCleanup(async () => {
    setAppState(prev => {
      if (!(taskId in prev.tasks)) {
        return prev
      }
      const nextTasks = { ...prev.tasks }
      delete nextTasks[taskId]
      return { ...prev, tasks: nextTasks }
    })
  })

  const selectedAgent = mainThreadAgentDefinition ?? DEFAULT_MAIN_SESSION_AGENT

  const taskState: LocalMainSessionTaskState = {
    ...createTaskStateBase(taskId, 'local_agent', description),
    type: 'local_agent',
    status: 'running',
    agentId: taskId,
    prompt: description,
    selectedAgent,
    agentType: 'main-session',
    abortController,
    unregisterCleanup,
    retrieved: false,
    lastReportedToolCount: 0,
    lastReportedTokenCount: 0,
    isBackgrounded: true,
    pendingMessages: [],
    retain: false,
    diskLoaded: false,
  }

  logForDebugging(
    `[LocalMainSessionTask] Registering task ${taskId} with description: ${description}`,
  )
  registerTask(taskState, setAppState)

  return { taskId, abortSignal: abortController.signal }
}

/**
 * Marks a backgrounded main session task as completed or failed and enqueues
 * a deduplicated `<task-notification>` when still backgrounded.
 */
export function completeMainSessionTask(
  taskId: string,
  success: boolean,
  setAppState: SetAppState,
): void {
  let wasBackgrounded = true
  let toolUseId: string | undefined
  let description = 'Background session'
  let outputFile: string | undefined
  let cleanupFn: (() => void) | undefined

  updateTaskState<LocalMainSessionTaskState>(taskId, setAppState, task => {
    if (task.status !== 'running' && task.status !== 'pending') {
      return task
    }
    wasBackgrounded = task.isBackgrounded ?? true
    toolUseId = task.toolUseId
    description = task.description || 'Background session'
    outputFile = task.outputFile
    cleanupFn = task.unregisterCleanup
    return {
      ...task,
      status: success ? 'completed' : 'failed',
      endTime: Date.now(),
      unregisterCleanup: undefined,
      messages: task.messages?.length ? [task.messages.at(-1)!] : undefined,
    }
  })

  cleanupFn?.()
  void evictTaskOutput(taskId)

  const finalStatus = success ? 'completed' : 'failed'
  if (wasBackgrounded) {
    notifyTaskTerminalOnce({
      taskId,
      taskType: 'local_agent',
      status: finalStatus,
      description,
      summary:
        finalStatus === 'completed'
          ? `Background session "${description}" completed`
          : `Background session "${description}" failed`,
      toolUseId,
      outputFile,
      setAppState,
    })
  } else {
    updateTaskState(taskId, setAppState, task => ({ ...task, notified: true }))
    emitTaskTerminatedSdk(taskId, finalStatus, {
      toolUseId,
      summary: description,
    })
  }
}

/**
 * Foregrounds a backgrounded main session task so its output renders in the
 * main REPL view while continuing execution.
 */
export function foregroundMainSessionTask(
  taskId: string,
  setAppState: SetAppState,
): Message[] | undefined {
  let taskMessages: Message[] | undefined

  setAppState(prev => {
    const task = prev.tasks[taskId]
    if (!task || task.type !== 'local_agent') {
      return prev
    }

    taskMessages = (task as LocalMainSessionTaskState).messages
    const prevId = prev.foregroundedTaskId
    const prevTask = prevId ? prev.tasks[prevId] : undefined
    const restorePrev =
      prevId && prevId !== taskId && prevTask?.type === 'local_agent'

    return {
      ...prev,
      foregroundedTaskId: taskId,
      tasks: {
        ...prev.tasks,
        ...(restorePrev
          ? { [prevId]: { ...prevTask, isBackgrounded: true } }
          : {}),
        [taskId]: { ...task, isBackgrounded: false },
      },
    }
  })

  return taskMessages
}

/**
 * Checks whether `task` is a backgrounded main-session task (`agentType === 'main-session'`).
 */
export function isMainSessionTask(
  task: unknown,
): task is LocalMainSessionTaskState {
  if (
    typeof task !== 'object' ||
    task === null ||
    !('type' in task) ||
    !('agentType' in task)
  ) {
    return false
  }
  return (
    task.type === 'local_agent' &&
    (task as LocalMainSessionTaskState).agentType === 'main-session'
  )
}

/**
 * Kills a running background main-session task, aborting its `AbortController`
 * and enqueueing a deduplicated `'killed'` `<task-notification>`.
 */
export function killMainSessionTask(
  taskId: string,
  setAppState: SetAppState,
): void {
  let description = 'Background session'
  let toolUseId: string | undefined
  let outputFile: string | undefined
  let cleanupFn: (() => void) | undefined
  let didKill = false

  updateTaskState<LocalMainSessionTaskState>(taskId, setAppState, task => {
    if (task.status !== 'running' && task.status !== 'pending') {
      return task
    }
    didKill = true
    description = task.description || 'Background session'
    toolUseId = task.toolUseId
    outputFile = task.outputFile
    cleanupFn = task.unregisterCleanup
    task.abortController?.abort()
    return {
      ...task,
      status: 'killed',
      endTime: Date.now(),
      abortController: undefined,
      unregisterCleanup: undefined,
    }
  })

  cleanupFn?.()
  if (didKill) {
    void evictTaskOutput(taskId)
    notifyTaskTerminalOnce({
      taskId,
      taskType: 'local_agent',
      status: 'killed',
      description,
      summary: `Background session "${description}" was stopped`,
      toolUseId,
      outputFile,
      setAppState,
    })
  }
}

export const LocalMainSessionTask: Task = {
  name: 'LocalMainSessionTask',
  type: 'local_agent',
  async kill(taskId, setAppState) {
    killMainSessionTask(taskId, setAppState)
  },
}

/**
 * Spawns an independent background `query()` call from `messages` and registers
 * it as a `LocalMainSessionTaskState`.
 */
export function startBackgroundSession({
  messages,
  queryParams,
  description,
  setAppState,
  agentDefinition,
}: {
  messages: Message[]
  queryParams: Omit<QueryParams, 'messages'>
  description: string
  setAppState: SetAppState
  agentDefinition?: AgentDescriptor
}): string {
  const { taskId, abortSignal } = registerMainSessionTask(
    description,
    setAppState,
    agentDefinition,
  )

  void recordTranscript(messages, {
    isSidechain: true,
    agentId: taskId,
  }).catch(err =>
    logForDebugging(`bg-session initial transcript write failed: ${err}`),
  )

  void (async () => {
    try {
      const { query } = await import('../query.js')
      const bgMessages: Message[] = [...messages]
      const recentActivities: ToolActivity[] = []
      let toolCount = 0
      let tokenCount = 0
      let lastRecordedUuid: UUID | null = messages.at(-1)?.uuid ?? null

      for await (const event of query({
        messages: bgMessages,
        ...queryParams,
      })) {
        if (abortSignal.aborted) {
          killMainSessionTask(taskId, setAppState)
          return
        }

        if (
          event.type !== 'user' &&
          event.type !== 'assistant' &&
          event.type !== 'system'
        ) {
          continue
        }

        bgMessages.push(event)

        void recordTranscript([event], {
          isSidechain: true,
          agentId: taskId,
          parentUuidHint: lastRecordedUuid,
        }).catch(err =>
          logForDebugging(`bg-session transcript write failed: ${err}`),
        )
        lastRecordedUuid = event.uuid

        if (event.type === 'assistant') {
          for (const block of event.message.content) {
            if (block.type === 'text') {
              tokenCount += roughTokenCountEstimation(block.text)
            } else if (block.type === 'tool_use') {
              toolCount++
              const activity: ToolActivity = {
                toolName: block.name,
                input: block.input as Record<string, unknown>,
              }
              recentActivities.push(activity)
              if (recentActivities.length > MAX_RECENT_ACTIVITIES) {
                recentActivities.shift()
              }
            }
          }
        }

        setAppState(prev => {
          const task = prev.tasks[taskId]
          if (!task || task.type !== 'local_agent') {
            return prev
          }
          const typedTask = task as LocalMainSessionTaskState
          const prevProgress = typedTask.progress
          if (
            prevProgress?.tokenCount === tokenCount &&
            prevProgress.toolUseCount === toolCount &&
            typedTask.messages === bgMessages
          ) {
            return prev
          }
          return {
            ...prev,
            tasks: {
              ...prev.tasks,
              [taskId]: {
                ...typedTask,
                progress: {
                  tokenCount,
                  toolUseCount: toolCount,
                  recentActivities:
                    prevProgress?.toolUseCount === toolCount
                      ? prevProgress.recentActivities
                      : [...recentActivities],
                },
                messages: bgMessages,
              },
            },
          }
        })
      }

      completeMainSessionTask(taskId, true, setAppState)
    } catch (error) {
      logError(error)
      completeMainSessionTask(taskId, false, setAppState)
    }
  })()

  return taskId
}
