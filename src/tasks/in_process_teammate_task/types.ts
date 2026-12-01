import type { TaskStateBase } from '../../task.js'
import type { Message } from '../../types/message.js'
import type { PermissionMode } from '../../types/permissions.js'

/**
 * Plain-data teammate identity stored in `AppState.tasks`.
 * Compatible with `src/types/forward.ts` `InProcessTeammateTaskState`.
 */
export type TeammateIdentity = {
  agentId: string
  agentName: string
  teamName: string
  color?: string
  planModeRequired: boolean
  parentSessionId: string
}

export type TeammateProgress = {
  toolUseCount: number
  tokenCount: number
  lastActivity?: string
  summary?: string
}

export type TeammateAgentDefinition = {
  agentType: string
  whenToUse?: string
  tools?: string[]
  model?: string
  memory?: string
  getSystemPrompt: () => string
}

export type InProcessTeammateTaskState = TaskStateBase & {
  [key: string]: unknown
  type: 'in_process_teammate'
  identity: TeammateIdentity
  prompt: string
  model?: string
  selectedAgent?: TeammateAgentDefinition
  abortController?: AbortController
  currentWorkAbortController?: AbortController
  unregisterCleanup?: () => void
  awaitingPlanApproval: boolean
  permissionMode: PermissionMode
  error?: string
  result?: { text: string; totalTokens?: number; toolUses?: number }
  progress?: TeammateProgress
  messages?: Message[]
  inProgressToolUseIDs?: Set<string>
  pendingUserMessages: string[]
  spinnerVerb?: string
  pastTenseVerb?: string
  isIdle: boolean
  shutdownRequested: boolean
  onIdleCallbacks?: Array<() => void>
  lastReportedToolCount: number
  lastReportedTokenCount: number
}

export function isInProcessTeammateTask(
  task: unknown,
): task is InProcessTeammateTaskState {
  return (
    typeof task === 'object' &&
    task !== null &&
    'type' in task &&
    (task as { type: unknown }).type === 'in_process_teammate' &&
    'identity' in task &&
    typeof (task as { identity: unknown }).identity === 'object' &&
    (task as { identity: unknown }).identity !== null
  )
}

/**
 * Hard 50-message UI buffer cap on `task.messages` to prevent multi-agent OOM.
 * Full conversation history lives in the runner's `allMessages` array.
 */
export const TEAMMATE_MESSAGES_UI_CAP = 50

/**
 * Appends `item` to `prev`, dropping oldest items so length never exceeds 50.
 */
export function appendCappedMessage<T>(
  prev: readonly T[] | undefined,
  item: T,
): T[] {
  if (prev === undefined || prev.length === 0) {
    return [item]
  }
  if (prev.length >= TEAMMATE_MESSAGES_UI_CAP) {
    const next = prev.slice(-(TEAMMATE_MESSAGES_UI_CAP - 1))
    next.push(item)
    return next
  }
  return [...prev, item]
}
