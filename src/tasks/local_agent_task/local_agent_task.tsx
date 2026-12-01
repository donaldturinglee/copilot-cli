/**
 * `LocalAgentTask` — Background & foreground-to-background subagent task
 * lifecycle, live progress tracking, pending message queue, output symlink/disk
 * writer, and deduplicated `<task-notification>` emission with `<worktree>` metadata.
 */

import { lstat } from 'fs/promises'
import { getSdkAgentProgressSummariesEnabled } from '../../bootstrap/state.js'
import { SYNTHETIC_OUTPUT_TOOL_NAME } from '../../constants/tools.js'
import {
  type AppState,
  IDLE_SPECULATION_STATE,
} from '../../state/app_state_store.js'
import {
  createTaskStateBase,
  type SetAppState,
  type Task,
  type TaskStateBase,
} from '../../task.js'
import { findToolByName, type Tools } from '../../tool.js'
import type { AgentToolResult } from '../../tools/agent_tool/agent_tool_utils.js'
import type { AgentDefinition } from '../../tools/agent_tool/load_agents_dir.js'
import type { TaskState } from '../../types/forward.js'
import { asAgentId } from '../../types/ids.js'
import type { Message } from '../../types/message.js'
import {
  createAbortController,
  createChildAbortController,
} from '../../utilities/abort_controller.js'
import { registerCleanup } from '../../utilities/cleanup_registry.js'
import { extractTextContent } from '../../utilities/messages.js'
import { getAgentTranscriptPath } from '../../utilities/session_storage.js'
import {
  appendTaskOutput,
  evictTaskOutput,
  getTaskOutputPath,
  initTaskOutputAsSymlink,
} from '../../utilities/task/disk_output.js'
import {
  notifyTaskTerminalOnce,
  PANEL_GRACE_MS,
  registerTask,
  updateTaskState,
} from '../../utilities/task/framework.js'
import { emitTaskProgress } from '../../utilities/task/sdk_progress.js'

export interface ToolActivity {
  toolName: string
  input: Record<string, unknown>
  activityDescription?: string
  isSearch?: boolean
  isRead?: boolean
}

export interface AgentProgress {
  toolUseCount: number
  tokenCount: number
  lastActivity?: ToolActivity
  recentActivities?: ToolActivity[]
  summary?: string
}

const MAX_RECENT_ACTIVITIES = 5

export interface ProgressTracker {
  toolUseCount: number
  latestInputTokens: number
  cumulativeOutputTokens: number
  recentActivities: ToolActivity[]
}

export function createProgressTracker(): ProgressTracker {
  return {
    toolUseCount: 0,
    latestInputTokens: 0,
    cumulativeOutputTokens: 0,
    recentActivities: [],
  }
}

export function getTokenCountFromTracker(tracker: ProgressTracker): number {
  return tracker.latestInputTokens + tracker.cumulativeOutputTokens
}

export type ActivityDescriptionResolver = (
  toolName: string,
  input: Record<string, unknown>,
) => string | undefined

function classifyToolSearchOrRead(
  toolName: string,
  input: Record<string, unknown>,
  tools?: Tools,
): { isSearch?: boolean; isRead?: boolean } | undefined {
  if (tools) {
    const matched = findToolByName(tools, toolName)
    if (matched?.isSearchOrReadCommand) {
      return matched.isSearchOrReadCommand(input)
    }
  }
  if (toolName === 'Read' || toolName === 'FileRead') {
    return { isRead: true, isSearch: false }
  }
  if (toolName === 'Grep' || toolName === 'Glob' || toolName === 'ToolSearch') {
    return { isRead: false, isSearch: true }
  }
  return undefined
}

export function updateProgressFromMessage(
  tracker: ProgressTracker,
  message: Message,
  resolveActivityDescription?: ActivityDescriptionResolver,
  tools?: Tools,
): void {
  if (message.type !== 'assistant') {
    return
  }
  const usage = message.message.usage
  if (usage) {
    tracker.latestInputTokens =
      (usage.input_tokens ?? 0) +
      (usage.cache_creation_input_tokens ?? 0) +
      (usage.cache_read_input_tokens ?? 0)
    tracker.cumulativeOutputTokens += usage.output_tokens ?? 0
  }
  for (const content of message.message.content) {
    if (content.type === 'tool_use') {
      tracker.toolUseCount++
      if (content.name !== SYNTHETIC_OUTPUT_TOOL_NAME) {
        const input = (content.input ?? {}) as Record<string, unknown>
        const classification = classifyToolSearchOrRead(
          content.name,
          input,
          tools,
        )
        tracker.recentActivities.push({
          toolName: content.name,
          input,
          activityDescription: resolveActivityDescription?.(
            content.name,
            input,
          ),
          isSearch: classification?.isSearch,
          isRead: classification?.isRead,
        })
      }
    }
  }
  while (tracker.recentActivities.length > MAX_RECENT_ACTIVITIES) {
    tracker.recentActivities.shift()
  }
}

export function getProgressUpdate(tracker: ProgressTracker): AgentProgress {
  return {
    toolUseCount: tracker.toolUseCount,
    tokenCount: getTokenCountFromTracker(tracker),
    lastActivity:
      tracker.recentActivities.length > 0
        ? tracker.recentActivities[tracker.recentActivities.length - 1]
        : undefined,
    recentActivities: [...tracker.recentActivities],
  }
}

export function createActivityDescriptionResolver(
  tools: Tools | undefined,
): ActivityDescriptionResolver {
  return (toolName, input) => {
    if (!tools) return undefined
    const tool = findToolByName(tools, toolName)
    return tool?.getActivityDescription?.(input) ?? undefined
  }
}

export type LocalAgentTaskState = TaskStateBase & {
  type: 'local_agent'
  agentId: string
  prompt: string
  selectedAgent?: AgentDefinition
  agentType: string
  model?: string
  abortController?: AbortController
  unregisterCleanup?: () => void
  error?: string
  result?: AgentToolResult
  progress?: AgentProgress
  retrieved: boolean
  messages?: Message[]
  lastReportedToolCount: number
  lastReportedTokenCount: number
  isBackgrounded: boolean
  pendingMessages: string[]
  retain: boolean
  diskLoaded: boolean
  evictAfter?: number
  worktreePath?: string
  worktreeBranch?: string
  [key: string]: unknown
}

export function isLocalAgentTask(task: unknown): task is LocalAgentTaskState {
  return (
    typeof task === 'object' &&
    task !== null &&
    'type' in task &&
    (task as { type: unknown }).type === 'local_agent'
  )
}

export function isPanelAgentTask(task: unknown): task is LocalAgentTaskState {
  return isLocalAgentTask(task) && task.agentType !== 'main-session'
}

export function queuePendingMessage(
  taskId: string,
  msg: string,
  setAppState: SetAppState,
): void {
  updateTaskState<LocalAgentTaskState>(taskId, setAppState, task => ({
    ...task,
    pendingMessages: [...task.pendingMessages, msg],
  }))
}

export function appendMessageToLocalAgent(
  taskId: string,
  message: Message,
  setAppState: SetAppState,
): void {
  updateTaskState<LocalAgentTaskState>(taskId, setAppState, task => ({
    ...task,
    messages: [...(task.messages ?? []), message],
  }))
}

export function drainPendingMessages(
  taskId: string,
  getAppState: () => AppState,
  setAppState: SetAppState,
): string[] {
  const task = getAppState().tasks[taskId]
  if (!isLocalAgentTask(task) || task.pendingMessages.length === 0) {
    return []
  }
  const drained = [...task.pendingMessages]
  updateTaskState<LocalAgentTaskState>(taskId, setAppState, t => ({
    ...t,
    pendingMessages: [],
  }))
  return drained
}

function abortActiveSpeculation(setAppState: SetAppState): void {
  let abortFn: (() => void) | undefined
  setAppState(prev => {
    if (prev.speculation.status !== 'active') {
      return prev
    }
    abortFn = prev.speculation.abort
    return {
      ...prev,
      speculation: IDLE_SPECULATION_STATE,
    }
  })
  abortFn?.()
}

export interface EnqueueAgentNotificationParams {
  taskId: string
  description: string
  status: 'completed' | 'failed' | 'killed'
  error?: string
  setAppState: SetAppState
  finalMessage?: string
  usage?: {
    totalTokens: number
    toolUses: number
    durationMs: number
  }
  toolUseId?: string
  worktreePath?: string
  worktreeBranch?: string
}

/**
 * Atomically marks the agent task notified and enqueues a `<task-notification>`
 * XML payload (including `<worktree>` metadata when isolated worktree changes
 * remain) via `notifyTaskTerminalOnce`.
 */
export function enqueueAgentNotification({
  taskId,
  description,
  status,
  error,
  setAppState,
  finalMessage,
  usage,
  toolUseId,
  worktreePath,
  worktreeBranch,
}: EnqueueAgentNotificationParams): boolean {
  abortActiveSpeculation(setAppState)

  const baseHeadline =
    status === 'completed'
      ? `Agent "${description}" completed`
      : status === 'failed'
        ? `Agent "${description}" failed: ${error || 'Unknown error'}`
        : `Agent "${description}" was stopped`

  const summaryParts: string[] = [baseHeadline]
  if (finalMessage) {
    summaryParts.push(finalMessage)
  }
  if (usage) {
    summaryParts.push(
      `(${usage.toolUses} tool uses, ${usage.totalTokens} tokens, ${usage.durationMs}ms)`,
    )
  }

  return notifyTaskTerminalOnce({
    taskId,
    taskType: 'local_agent',
    status,
    description,
    summary: summaryParts.join('\n'),
    toolUseId,
    outputFile: getTaskOutputPath(taskId),
    worktreePath,
    worktreeBranch,
    setAppState,
  })
}

const taskOutputSymlinkStatus = new Map<string, Promise<boolean>>()

function trackTaskOutputInit(taskId: string, targetPath: string): void {
  const checkPromise = initTaskOutputAsSymlink(taskId, targetPath).then(
    async outputPath => {
      try {
        const st = await lstat(outputPath)
        return st.isSymbolicLink()
      } catch {
        return false
      }
    },
    () => false,
  )
  taskOutputSymlinkStatus.set(taskId, checkPromise)
}

/**
 * Mirrors assistant text and tool activity into the task `.output` file when
 * `initTaskOutputAsSymlink` fell back to a regular file (e.g., Windows EPERM).
 */
export async function appendFallbackAgentTaskOutput(
  taskId: string,
  message: Message,
): Promise<void> {
  const statusPromise = taskOutputSymlinkStatus.get(taskId)
  if (!statusPromise) {
    return
  }
  const isSymlink = await statusPromise
  if (isSymlink) {
    return
  }
  if (message.type === 'assistant') {
    const text = extractTextContent(message.message.content, '\n').trim()
    if (text) {
      appendTaskOutput(taskId, `${text}\n`)
    }
  }
}

export const LocalAgentTask: Task = {
  name: 'LocalAgentTask',
  type: 'local_agent',
  async kill(taskId: string, setAppState: SetAppState): Promise<void> {
    killAsyncAgent(taskId, setAppState)
  },
}

export function killAsyncAgent(taskId: string, setAppState: SetAppState): void {
  let killed = false
  let abortCtrl: AbortController | undefined
  let cleanupFn: (() => void) | undefined

  updateTaskState<LocalAgentTaskState>(taskId, setAppState, task => {
    if (task.status !== 'running' && task.status !== 'pending') {
      return task
    }
    killed = true
    abortCtrl = task.abortController
    cleanupFn = task.unregisterCleanup
    return {
      ...task,
      status: 'killed',
      endTime: Date.now(),
      evictAfter: task.retain ? undefined : Date.now() + PANEL_GRACE_MS,
      abortController: undefined,
      unregisterCleanup: undefined,
      selectedAgent: undefined,
    }
  })

  abortCtrl?.abort()
  cleanupFn?.()
  if (killed) {
    taskOutputSymlinkStatus.delete(taskId)
    void evictTaskOutput(taskId)
  }
}

export function killAllRunningAgentTasks(
  tasks: Record<string, TaskState>,
  setAppState: SetAppState,
): void {
  for (const [taskId, task] of Object.entries(tasks)) {
    if (task.type === 'local_agent' && task.status === 'running') {
      killAsyncAgent(taskId, setAppState)
    }
  }
}

export function markAgentsNotified(
  taskId: string,
  setAppState: SetAppState,
): void {
  updateTaskState<LocalAgentTaskState>(taskId, setAppState, task => {
    if (task.notified) {
      return task
    }
    return {
      ...task,
      notified: true,
    }
  })
}

export function updateAgentProgress(
  taskId: string,
  progress: AgentProgress,
  setAppState: SetAppState,
): void {
  updateTaskState<LocalAgentTaskState>(taskId, setAppState, task => {
    if (task.status !== 'running') {
      return task
    }
    const existingSummary = task.progress?.summary
    return {
      ...task,
      progress: existingSummary
        ? {
            ...progress,
            summary: existingSummary,
          }
        : progress,
    }
  })
}

export function updateAgentSummary(
  taskId: string,
  summary: string,
  setAppState: SetAppState,
): void {
  let captured: {
    tokenCount: number
    toolUseCount: number
    startTime: number
    toolUseId: string | undefined
  } | null = null

  updateTaskState<LocalAgentTaskState>(taskId, setAppState, task => {
    if (task.status !== 'running') {
      return task
    }
    captured = {
      tokenCount: task.progress?.tokenCount ?? 0,
      toolUseCount: task.progress?.toolUseCount ?? 0,
      startTime: task.startTime,
      toolUseId: task.toolUseId,
    }
    return {
      ...task,
      progress: {
        ...task.progress,
        toolUseCount: task.progress?.toolUseCount ?? 0,
        tokenCount: task.progress?.tokenCount ?? 0,
        summary,
      },
    }
  })

  if (captured && getSdkAgentProgressSummariesEnabled()) {
    const { tokenCount, toolUseCount, startTime, toolUseId } = captured as {
      tokenCount: number
      toolUseCount: number
      startTime: number
      toolUseId: string | undefined
    }
    emitTaskProgress({
      taskId,
      toolUseId,
      description: summary,
      startTime,
      totalTokens: tokenCount,
      toolUses: toolUseCount,
      summary,
    })
  }
}

export function completeAgentTask(
  result: AgentToolResult,
  setAppState: SetAppState,
  worktreeInfo?: { worktreePath?: string; worktreeBranch?: string },
): void {
  const taskId = result.agentId
  let cleanupFn: (() => void) | undefined
  updateTaskState<LocalAgentTaskState>(taskId, setAppState, task => {
    if (task.status !== 'running') {
      return task
    }
    cleanupFn = task.unregisterCleanup
    return {
      ...task,
      status: 'completed',
      result,
      endTime: Date.now(),
      evictAfter: task.retain ? undefined : Date.now() + PANEL_GRACE_MS,
      abortController: undefined,
      unregisterCleanup: undefined,
      selectedAgent: undefined,
      ...(worktreeInfo?.worktreePath
        ? { worktreePath: worktreeInfo.worktreePath }
        : {}),
      ...(worktreeInfo?.worktreeBranch
        ? { worktreeBranch: worktreeInfo.worktreeBranch }
        : {}),
    }
  })
  cleanupFn?.()
  taskOutputSymlinkStatus.delete(taskId)
  void evictTaskOutput(taskId)
}

export function failAgentTask(
  taskId: string,
  error: string,
  setAppState: SetAppState,
  worktreeInfo?: { worktreePath?: string; worktreeBranch?: string },
): void {
  let cleanupFn: (() => void) | undefined
  updateTaskState<LocalAgentTaskState>(taskId, setAppState, task => {
    if (task.status !== 'running') {
      return task
    }
    cleanupFn = task.unregisterCleanup
    return {
      ...task,
      status: 'failed',
      error,
      endTime: Date.now(),
      evictAfter: task.retain ? undefined : Date.now() + PANEL_GRACE_MS,
      abortController: undefined,
      unregisterCleanup: undefined,
      selectedAgent: undefined,
      ...(worktreeInfo?.worktreePath
        ? { worktreePath: worktreeInfo.worktreePath }
        : {}),
      ...(worktreeInfo?.worktreeBranch
        ? { worktreeBranch: worktreeInfo.worktreeBranch }
        : {}),
    }
  })
  cleanupFn?.()
  taskOutputSymlinkStatus.delete(taskId)
  void evictTaskOutput(taskId)
}

export interface SpawnLocalAgentTaskParams {
  agentId: string
  description: string
  prompt: string
  selectedAgent: AgentDefinition
  setAppState: SetAppState
  parentAbortController?: AbortController
  toolUseId?: string
  model?: string
}

/**
 * Spawns and registers a background `LocalAgentTaskState` in `AppState.tasks`.
 */
export function spawnLocalAgentTask({
  agentId,
  description,
  prompt,
  selectedAgent,
  setAppState,
  parentAbortController,
  toolUseId,
  model,
}: SpawnLocalAgentTaskParams): LocalAgentTaskState {
  trackTaskOutputInit(agentId, getAgentTranscriptPath(asAgentId(agentId)))

  const abortController = parentAbortController
    ? createChildAbortController(parentAbortController)
    : createAbortController()

  const unregisterCleanup = registerCleanup(async () => {
    killAsyncAgent(agentId, setAppState)
  })

  const taskState: LocalAgentTaskState = {
    ...createTaskStateBase(agentId, 'local_agent', description, toolUseId),
    type: 'local_agent',
    status: 'running',
    agentId,
    prompt,
    selectedAgent,
    agentType: selectedAgent.agentType ?? 'general-purpose',
    ...(model ? { model } : {}),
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

  registerTask(taskState, setAppState)
  return taskState
}

export const registerAsyncAgent = spawnLocalAgentTask

const backgroundSignalResolvers = new Map<string, () => void>()

export interface RegisterAgentForegroundParams {
  agentId: string
  description: string
  prompt: string
  selectedAgent: AgentDefinition
  setAppState: SetAppState
  autoBackgroundMs?: number
  toolUseId?: string
  model?: string
}

export function registerAgentForeground({
  agentId,
  description,
  prompt,
  selectedAgent,
  setAppState,
  autoBackgroundMs,
  toolUseId,
  model,
}: RegisterAgentForegroundParams): {
  taskId: string
  backgroundSignal: Promise<void>
  cancelAutoBackground?: () => void
} {
  trackTaskOutputInit(agentId, getAgentTranscriptPath(asAgentId(agentId)))
  const abortController = createAbortController()
  const unregisterCleanup = registerCleanup(async () => {
    killAsyncAgent(agentId, setAppState)
  })

  const taskState: LocalAgentTaskState = {
    ...createTaskStateBase(agentId, 'local_agent', description, toolUseId),
    type: 'local_agent',
    status: 'running',
    agentId,
    prompt,
    selectedAgent,
    agentType: selectedAgent.agentType ?? 'general-purpose',
    ...(model ? { model } : {}),
    abortController,
    unregisterCleanup,
    retrieved: false,
    lastReportedToolCount: 0,
    lastReportedTokenCount: 0,
    isBackgrounded: false,
    pendingMessages: [],
    retain: false,
    diskLoaded: false,
  }

  let resolveBackgroundSignal: (() => void) | undefined
  const backgroundSignal = new Promise<void>(resolve => {
    resolveBackgroundSignal = resolve
  })
  if (resolveBackgroundSignal) {
    backgroundSignalResolvers.set(agentId, resolveBackgroundSignal)
  }
  registerTask(taskState, setAppState)

  let cancelAutoBackground: (() => void) | undefined
  if (autoBackgroundMs !== undefined && autoBackgroundMs > 0) {
    const timer = setTimeout(() => {
      setAppState(prev => {
        const prevTask = prev.tasks[agentId]
        if (!isLocalAgentTask(prevTask) || prevTask.isBackgrounded) {
          return prev
        }
        return {
          ...prev,
          tasks: {
            ...prev.tasks,
            [agentId]: {
              ...prevTask,
              isBackgrounded: true,
            },
          },
        }
      })
      const resolver = backgroundSignalResolvers.get(agentId)
      if (resolver) {
        resolver()
        backgroundSignalResolvers.delete(agentId)
      }
    }, autoBackgroundMs)
    cancelAutoBackground = () => clearTimeout(timer)
  }

  return {
    taskId: agentId,
    backgroundSignal,
    cancelAutoBackground,
  }
}

/**
 * Transitions a running foreground agent task into background execution.
 */
export function backgroundLocalAgentTask(
  taskId: string,
  getAppState: () => AppState,
  setAppState: SetAppState,
): boolean {
  const state = getAppState()
  const task = state.tasks[taskId]
  if (!isLocalAgentTask(task) || task.isBackgrounded) {
    return false
  }

  setAppState(prev => {
    const prevTask = prev.tasks[taskId]
    if (!isLocalAgentTask(prevTask)) {
      return prev
    }
    return {
      ...prev,
      tasks: {
        ...prev.tasks,
        [taskId]: {
          ...prevTask,
          isBackgrounded: true,
        },
      },
    }
  })

  const resolver = backgroundSignalResolvers.get(taskId)
  if (resolver) {
    resolver()
    backgroundSignalResolvers.delete(taskId)
  }
  return true
}

export const backgroundAgentTask = backgroundLocalAgentTask

export function unregisterAgentForeground(
  taskId: string,
  setAppState: SetAppState,
): void {
  backgroundSignalResolvers.delete(taskId)
  let cleanupFn: (() => void) | undefined
  setAppState(prev => {
    const task = prev.tasks[taskId]
    if (!isLocalAgentTask(task) || task.isBackgrounded) {
      return prev
    }
    cleanupFn = task.unregisterCleanup
    const { [taskId]: _removed, ...rest } = prev.tasks
    return {
      ...prev,
      tasks: rest,
    }
  })
  cleanupFn?.()
}
