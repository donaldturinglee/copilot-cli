/**
 * Concrete union of all `TaskState` variants (`LocalShellTaskState`,
 * `DreamTaskState`, `LocalAgentTaskState`, `LocalMainSessionTaskState`,
 * `InProcessTeammateTaskState`, `RemoteAgentTaskState`, `LocalWorkflowTaskState`,
 * `MonitorMcpTaskState`) and runtime type guards, compatible with
 * `src/types/forward.ts`'s `TaskState`.
 */

import type { TaskStateBase } from '../task.js'
import type { AgentColorName, TodoItem } from '../types/forward.js'
import type { AssistantMessage, Message } from '../types/message.js'
import type { PermissionMode } from '../types/permissions.js'
import type { SdkWorkflowProgress } from '../types/tools.js'
import {
  type DreamPhase,
  type DreamTaskState,
  type DreamTurn,
  isDreamTask,
} from './dream_task/dream_task.js'
import {
  type BashTaskKind,
  isLocalShellTask,
  type LocalShellCommandHandle,
  type LocalShellExecResult,
  type LocalShellTaskState,
} from './local_shell_task/guards.js'

export {
  isDreamTask,
  isLocalShellTask,
  type BashTaskKind,
  type DreamPhase,
  type DreamTaskState,
  type DreamTurn,
  type LocalShellCommandHandle,
  type LocalShellExecResult,
  type LocalShellTaskState,
}

type TaskStateFields = {
  [K in keyof TaskStateBase]: TaskStateBase[K]
}

export type ToolActivity = {
  toolName: string
  input: Record<string, unknown>
  activityDescription?: string | null
}

export type AgentProgress = {
  toolUseCount: number
  tokenCount: number
  lastActivity?: ToolActivity
  recentActivities?: ToolActivity[]
  summary?: string
}

export type AgentDescriptor = {
  agentType: string
  whenToUse?: string
  color?: AgentColorName | string
  source?: string
  getSystemPrompt?: () => string
}

export type LocalAgentResult = {
  content: AssistantMessage['message']['content']
  totalDurationMs?: number
  totalTokens?: number
  totalToolUseCount?: number
}

export type LocalAgentTaskState = TaskStateFields & {
  type: 'local_agent'
  agentId: string
  prompt: string
  selectedAgent?: AgentDescriptor
  agentType: string
  model?: string
  abortController?: AbortController
  unregisterCleanup?: () => void
  error?: string
  result?: LocalAgentResult
  progress?: AgentProgress
  retrieved: boolean
  messages?: Message[]
  lastReportedToolCount: number
  lastReportedTokenCount: number
  isBackgrounded: boolean
  pendingMessages: string[]
  retain?: boolean
  diskLoaded?: boolean
  evictAfter?: number
  worktreePath?: string
  worktreeBranch?: string
}

export type LocalMainSessionTaskState = LocalAgentTaskState & {
  agentType: 'main-session'
}

export type TeammateIdentity = {
  agentId: string
  agentName: string
  teamName: string
  color?: string
  planModeRequired?: boolean
  parentSessionId?: string
}

export type InProcessTeammateTaskState = TaskStateFields & {
  type: 'in_process_teammate'
  identity: TeammateIdentity
  prompt: string
  model?: string
  abortController?: AbortController
  awaitingPlanApproval: boolean
  permissionMode?: PermissionMode
  isIdle: boolean
  shutdownRequested: boolean
  lastReportedToolCount: number
  lastReportedTokenCount: number
  inProgressToolUseCount?: number
  currentWorkAbortController?: AbortController
  unregisterCleanup?: () => void
  error?: string
  result?: LocalAgentResult
  progress?: AgentProgress
  messages?: Message[]
  pendingUserMessages: string[]
}

export type RemoteTaskType =
  | 'remote-agent'
  | 'ultraplan'
  | 'autofix-pr'
  | 'background-pr'
  | 'remote-review'

export type UltraplanPhase = 'running' | 'needs_input' | 'plan_ready'

export type RemoteReviewStage = 'finding' | 'verifying' | 'synthesizing'

export type RemoteReviewProgress = {
  stage?: RemoteReviewStage
  bugsFound: number
  bugsVerified: number
  bugsRefuted?: number
}

export type RemoteTaskMetadata = {
  remoteTaskType: RemoteTaskType
  sessionId: string
  command: string
  title: string
  todoList: TodoItem[]
  log: Message[]
  isUltraplan?: boolean
  ultraplanPhase?: UltraplanPhase
  isRemoteReview?: boolean
  reviewProgress?: RemoteReviewProgress
  prNumber?: number
  prUrl?: string
  repoName?: string
}

export type RemoteAgentTaskState = TaskStateFields &
  RemoteTaskMetadata & {
    type: 'remote_agent'
    statusMessage?: string
    pollTimer?: ReturnType<typeof setInterval>
    unregisterCleanup?: () => void
    abortController?: AbortController
  }

export type LocalWorkflowTaskState = TaskStateFields & {
  type: 'local_workflow'
  workflowName?: string
  summary?: string
  agentCount?: number
  skipTranscript?: boolean
  workflowProgress?: SdkWorkflowProgress[]
  abortController?: AbortController
}

export type MonitorMcpTaskState = TaskStateFields & {
  type: 'monitor_mcp'
  command: string
  serverName?: string
  abortController?: AbortController
}

export type TaskState =
  | LocalShellTaskState
  | LocalAgentTaskState
  | RemoteAgentTaskState
  | InProcessTeammateTaskState
  | LocalWorkflowTaskState
  | MonitorMcpTaskState
  | DreamTaskState

export type BackgroundTaskState = TaskState

/**
 * Checks if a task should be shown in the background tasks status indicator:
 * 1. Running or pending
 * 2. Explicitly backgrounded (`isBackgrounded !== false`)
 */
export function isBackgroundTask(task: unknown): task is BackgroundTaskState {
  if (typeof task !== 'object' || task === null || !('status' in task)) {
    return false
  }
  const candidate = task as Partial<TaskStateBase> & {
    isBackgrounded?: boolean
  }
  if (candidate.status !== 'running' && candidate.status !== 'pending') {
    return false
  }
  if (candidate.isBackgrounded === false) {
    return false
  }
  return true
}

export function isLocalAgentTask(task: unknown): task is LocalAgentTaskState {
  return (
    typeof task === 'object' &&
    task !== null &&
    'type' in task &&
    task.type === 'local_agent'
  )
}

/**
 * Checks whether a `local_agent` task should remain visible in the agent
 * navigation panel (active backgrounded task or held in the post-completion
 * grace/retain window).
 */
export function isPanelAgentTask(task: unknown): task is LocalAgentTaskState {
  if (!isLocalAgentTask(task)) {
    return false
  }
  if (task.isBackgrounded === false) {
    return false
  }
  if (task.status === 'running' || task.status === 'pending') {
    return true
  }
  if (task.retain) {
    return true
  }
  return (task.evictAfter ?? 0) > Date.now()
}

export function isInProcessTeammateTask(
  task: unknown,
): task is InProcessTeammateTaskState {
  return (
    typeof task === 'object' &&
    task !== null &&
    'type' in task &&
    task.type === 'in_process_teammate'
  )
}

export function isRemoteAgentTask(task: unknown): task is RemoteAgentTaskState {
  return (
    typeof task === 'object' &&
    task !== null &&
    'type' in task &&
    task.type === 'remote_agent'
  )
}

export function isLocalWorkflowTask(
  task: unknown,
): task is LocalWorkflowTaskState {
  return (
    typeof task === 'object' &&
    task !== null &&
    'type' in task &&
    task.type === 'local_workflow'
  )
}

export function isMonitorMcpTask(task: unknown): task is MonitorMcpTaskState {
  return (
    typeof task === 'object' &&
    task !== null &&
    'type' in task &&
    task.type === 'monitor_mcp'
  )
}
