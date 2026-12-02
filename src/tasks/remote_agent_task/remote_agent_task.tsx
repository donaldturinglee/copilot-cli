import {
  OUTPUT_FILE_TAG,
  STATUS_TAG,
  SUMMARY_TAG,
  TASK_ID_TAG,
  TASK_NOTIFICATION_TAG,
  TASK_TYPE_TAG,
} from '../../constants/xml.js'
import { getRemoteSessionUrl } from '../../constants/product.js'
import {
  createRemoteSessionConfig,
  RemoteSessionManager,
  type RemoteSessionManagerDeps,
} from '../../remote/remote_session_manager.js'
import { resolveOrganizationUuid } from '../../services/api/session_ingress.js'
import type { AppState } from '../../state/app_state_store.js'
import {
  createTaskStateBase,
  generateTaskId as createTaskId,
  type Task,
} from '../../task.js'
import {
  isRemoteAgentTask,
  type RemoteAgentTaskState,
  type RemoteTaskType,
} from '../types.js'
import type { TodoItem } from '../../types/forward.js'
import type { Message } from '../../types/message.js'
import { getClaudeAiOauthTokens } from '../../utilities/auth.js'
import { registerCleanup } from '../../utilities/cleanup_registry.js'
import { logForDebugging } from '../../utilities/debug.js'
import { errorMessage } from '../../utilities/errors.js'
import { enqueuePendingNotification } from '../../utilities/message_queue_manager.js'
import {
  registerTask,
  updateTaskState,
} from '../../utilities/task/framework.js'
import {
  archiveRemoteSession,
  createRemoteSession,
} from '../../utilities/teleport.js'

export { isRemoteAgentTask, type RemoteAgentTaskState, type RemoteTaskType }

type SetAppState = (updater: (prev: AppState) => AppState) => void

const activeManagers = new Map<string, RemoteSessionManager>()

function escapeXmlText(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

/**
 * Formats and enqueues a `<task-notification>` XML event when a remote background
 * agent task completes, fails, or is killed.
 */
export function emitRemoteTaskNotification(args: {
  taskId: string
  status: 'completed' | 'failed' | 'killed'
  summary: string
  sessionId: string
  outputFile?: string
}): void {
  const url = getRemoteSessionUrl(args.sessionId)
  const lines = [
    `<${TASK_NOTIFICATION_TAG}>`,
    `<${TASK_ID_TAG}>${escapeXmlText(args.taskId)}</${TASK_ID_TAG}>`,
    `<${TASK_TYPE_TAG}>remote_agent</${TASK_TYPE_TAG}>`,
    `<${STATUS_TAG}>${args.status}</${STATUS_TAG}>`,
    `<${SUMMARY_TAG}>${escapeXmlText(args.summary)} (${escapeXmlText(url)})</${SUMMARY_TAG}>`,
  ]
  if (args.outputFile) {
    lines.push(
      `<${OUTPUT_FILE_TAG}>${escapeXmlText(args.outputFile)}</${OUTPUT_FILE_TAG}>`,
    )
  }
  lines.push(`</${TASK_NOTIFICATION_TAG}>`)

  enqueuePendingNotification({
    value: lines.join('\n'),
    mode: 'task-notification',
  })
}

function extractTodosFromMessage(msg: Message): TodoItem[] | null {
  if (msg.type !== 'assistant') return null
  for (const block of msg.message.content) {
    if (
      block.type === 'tool_use' &&
      (block.name === 'TodoWrite' || block.name === 'todo_write') &&
      typeof block.input === 'object' &&
      block.input !== null &&
      Array.isArray((block.input as { todos?: unknown[] }).todos)
    ) {
      const rawTodos = (block.input as { todos: unknown[] }).todos
      const parsed: TodoItem[] = []
      for (const item of rawTodos) {
        if (typeof item === 'object' && item !== null) {
          const rec = item as Record<string, unknown>
          const content = typeof rec.content === 'string' ? rec.content : ''
          const status =
            rec.status === 'in_progress' || rec.status === 'completed'
              ? rec.status
              : 'pending'
          if (content) {
            parsed.push({
              content,
              status,
              ...(typeof rec.activeForm === 'string'
                ? { activeForm: rec.activeForm }
                : {}),
            })
          }
        }
      }
      return parsed
    }
  }
  return null
}

export type RegisterRemoteAgentTaskOptions = {
  remoteTaskType: RemoteTaskType
  sessionId: string
  title: string
  command: string
  setAppState: SetAppState
  isUltraplan?: boolean
  isRemoteReview?: boolean
  prNumber?: number
  prUrl?: string
  repoName?: string
  connectWebSocket?: boolean
  managerDeps?: RemoteSessionManagerDeps
}

/**
 * Registers an existing remote CCR session as a tracked `RemoteAgentTaskState`
 * in `AppState.tasks` and optionally attaches a live `RemoteSessionManager`.
 */
export function registerRemoteAgentTask(
  options: RegisterRemoteAgentTaskOptions,
): { taskId: string; sessionUrl: string } {
  const taskId = createTaskId('remote_agent')
  const base = createTaskStateBase(taskId, 'remote_agent', options.title)
  const abortController = new AbortController()

  const unregisterCleanup = registerCleanup(async () => {
    const mgr = activeManagers.get(taskId)
    if (mgr) {
      mgr.disconnect()
      activeManagers.delete(taskId)
    }
  })

  const initialTaskState: RemoteAgentTaskState = {
    ...base,
    type: 'remote_agent',
    remoteTaskType: options.remoteTaskType,
    sessionId: options.sessionId,
    command: options.command,
    title: options.title,
    todoList: [],
    log: [],
    isUltraplan: options.isUltraplan,
    ultraplanPhase: options.isUltraplan ? 'running' : undefined,
    isRemoteReview: options.isRemoteReview,
    prNumber: options.prNumber,
    prUrl: options.prUrl,
    repoName: options.repoName,
    statusMessage: 'Running remotely',
    abortController,
    unregisterCleanup,
  }

  registerTask(initialTaskState, options.setAppState)
  options.setAppState(prev => ({
    ...prev,
    remoteBackgroundTaskCount: prev.remoteBackgroundTaskCount + 1,
  }))

  if (options.connectWebSocket !== false) {
    const accessToken = getClaudeAiOauthTokens()?.accessToken
    const orgUuid = resolveOrganizationUuid()
    if (accessToken && orgUuid) {
      const config = createRemoteSessionConfig(
        options.sessionId,
        accessToken,
        orgUuid,
        false,
      )
      const manager = new RemoteSessionManager(
        config,
        {
          onMessage: message => {
            const todos = extractTodosFromMessage(message)
            updateTaskState<RemoteAgentTaskState>(
              taskId,
              options.setAppState,
              task => ({
                ...task,
                log: [...task.log.slice(-199), message],
                ...(todos ? { todoList: todos } : {}),
              }),
            )
          },
          onPermissionRequest: (req, reqId) => {
            updateTaskState<RemoteAgentTaskState>(
              taskId,
              options.setAppState,
              task => ({
                ...task,
                statusMessage: `Awaiting permission for ${req.toolName} (${reqId.slice(0, 8)})`,
              }),
            )
          },
          onComplete: () => {
            let shouldNotify = false
            let outputFile: string | undefined
            updateTaskState<RemoteAgentTaskState>(
              taskId,
              options.setAppState,
              task => {
                if (task.status !== 'running') return task
                shouldNotify = !task.notified
                outputFile = task.outputFile
                return {
                  ...task,
                  status: 'completed',
                  endTime: Date.now(),
                  notified: true,
                  statusMessage: 'Completed',
                }
              },
            )
            manager.disconnect()
            activeManagers.delete(taskId)
            unregisterCleanup()
            if (shouldNotify) {
              emitRemoteTaskNotification({
                taskId,
                status: 'completed',
                summary: `Remote task "${options.title}" completed`,
                sessionId: options.sessionId,
                outputFile,
              })
            }
          },
          onError: err => {
            logForDebugging(
              `[RemoteAgentTask] ${taskId} error: ${err.message}`,
              { level: 'error' },
            )
            let shouldNotify = false
            let outputFile: string | undefined
            updateTaskState<RemoteAgentTaskState>(
              taskId,
              options.setAppState,
              task => {
                if (task.status !== 'running') return task
                shouldNotify = !task.notified
                outputFile = task.outputFile
                return {
                  ...task,
                  status: 'failed',
                  endTime: Date.now(),
                  notified: true,
                  statusMessage: err.message,
                }
              },
            )
            if (shouldNotify) {
              emitRemoteTaskNotification({
                taskId,
                status: 'failed',
                summary: `Remote task "${options.title}" failed: ${err.message}`,
                sessionId: options.sessionId,
                outputFile,
              })
            }
          },
        },
        options.managerDeps,
      )
      activeManagers.set(taskId, manager)
      manager.connect()
    }
  }

  return {
    taskId,
    sessionUrl: getRemoteSessionUrl(options.sessionId),
  }
}

export type SpawnRemoteAgentTaskOptions = {
  command: string
  title?: string
  remoteTaskType?: RemoteTaskType
  model?: string
  environmentId?: string
  setAppState: SetAppState
  isUltraplan?: boolean
  managerDeps?: RemoteSessionManagerDeps
}

/**
 * Creates a new remote session via Teleport and registers it as a background
 * `RemoteAgentTask`.
 */
export async function spawnRemoteAgentTask(
  options: SpawnRemoteAgentTaskOptions,
): Promise<{ taskId: string; sessionId: string; sessionUrl: string }> {
  const title = options.title ?? options.command.slice(0, 80)
  const session = await createRemoteSession({
    initialMessage: options.command,
    title,
    model: options.model,
    environmentId: options.environmentId,
  })

  const registered = registerRemoteAgentTask({
    remoteTaskType: options.remoteTaskType ?? 'remote-agent',
    sessionId: session.id,
    title: session.title || title,
    command: options.command,
    setAppState: options.setAppState,
    isUltraplan: options.isUltraplan,
    managerDeps: options.managerDeps,
  })

  return {
    taskId: registered.taskId,
    sessionId: session.id,
    sessionUrl: registered.sessionUrl,
  }
}

export const RemoteAgentTask: Task = {
  name: 'RemoteAgentTask',
  type: 'remote_agent',
  async kill(taskId: string, setAppState: SetAppState): Promise<void> {
    let sessionIdToArchive: string | null = null
    let title = 'Remote task'
    let shouldNotify = false
    let outputFile: string | undefined

    updateTaskState<RemoteAgentTaskState>(taskId, setAppState, task => {
      sessionIdToArchive = task.sessionId
      title = task.title
      outputFile = task.outputFile
      if (task.pollTimer) {
        clearInterval(task.pollTimer)
      }
      task.abortController?.abort()
      task.unregisterCleanup?.()
      if (task.status !== 'running' && task.status !== 'pending') {
        return task
      }
      shouldNotify = !task.notified
      return {
        ...task,
        status: 'killed',
        endTime: Date.now(),
        notified: true,
        pollTimer: undefined,
        statusMessage: 'Killed',
      }
    })

    const mgr = activeManagers.get(taskId)
    if (mgr) {
      mgr.cancelSession()
      mgr.disconnect()
      activeManagers.delete(taskId)
    }

    if (sessionIdToArchive) {
      try {
        await archiveRemoteSession(sessionIdToArchive)
      } catch (err) {
        logForDebugging(
          `[RemoteAgentTask] Failed to archive ${sessionIdToArchive}: ${errorMessage(err)}`,
        )
      }
      if (shouldNotify) {
        emitRemoteTaskNotification({
          taskId,
          status: 'killed',
          summary: `Remote task "${title}" stopped`,
          sessionId: sessionIdToArchive,
          outputFile,
        })
      }
    }
  },
}
