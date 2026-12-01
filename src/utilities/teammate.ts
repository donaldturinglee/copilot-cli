/**
 * Teammate identity resolution and lifecycle helpers for agent swarms.
 *
 * Resolution precedence:
 * 1. `AsyncLocalStorage` (`TeammateContext`) for in-process teammates
 * 2. `dynamicTeamContext` for pane-spawned teammates via CLI flags
 * 3. `CLAUDE_CODE_*` environment variables / passed `teamContext`
 */

import type { AppState } from '../state/app_state_store.js'
import { isEnvTruthy } from './env_utils.js'
import { getTeammateContext } from './teammate_context.js'

export {
  createTeammateContext,
  getTeammateContext,
  isInProcessTeammate,
  runWithTeammateContext,
  type TeammateContext,
} from './teammate_context.js'

export type DynamicTeamContext = {
  agentId: string
  agentName: string
  teamName: string
  color?: string
  planModeRequired: boolean
  parentSessionId?: string
}

let dynamicTeamContext: DynamicTeamContext | null = null

export function setDynamicTeamContext(context: DynamicTeamContext | null): void {
  dynamicTeamContext = context
}

export function clearDynamicTeamContext(): void {
  dynamicTeamContext = null
}

export function getDynamicTeamContext(): DynamicTeamContext | null {
  return dynamicTeamContext
}

export function getParentSessionId(): string | undefined {
  const inProcessCtx = getTeammateContext()
  if (inProcessCtx) return inProcessCtx.parentSessionId
  return dynamicTeamContext?.parentSessionId
}

export function getAgentId(): string | undefined {
  const inProcessCtx = getTeammateContext()
  if (inProcessCtx) return inProcessCtx.agentId
  return dynamicTeamContext?.agentId ?? process.env.CLAUDE_CODE_AGENT_ID
}

export function getAgentName(): string | undefined {
  const inProcessCtx = getTeammateContext()
  if (inProcessCtx) return inProcessCtx.agentName
  return dynamicTeamContext?.agentName ?? process.env.CLAUDE_CODE_AGENT_NAME
}

function extractTeamName(teamContext: unknown): string | undefined {
  if (
    typeof teamContext === 'object' &&
    teamContext !== null &&
    'teamName' in teamContext &&
    typeof (teamContext as { teamName: unknown }).teamName === 'string'
  ) {
    return (teamContext as { teamName: string }).teamName
  }
  return undefined
}

function extractLeadAgentId(teamContext: unknown): string | undefined {
  if (
    typeof teamContext === 'object' &&
    teamContext !== null &&
    'leadAgentId' in teamContext &&
    typeof (teamContext as { leadAgentId: unknown }).leadAgentId === 'string'
  ) {
    return (teamContext as { leadAgentId: string }).leadAgentId
  }
  return undefined
}

export function getTeamName(teamContext?: unknown): string | undefined {
  const inProcessCtx = getTeammateContext()
  if (inProcessCtx) return inProcessCtx.teamName
  if (dynamicTeamContext?.teamName) return dynamicTeamContext.teamName
  const fromContext = extractTeamName(teamContext)
  if (fromContext) return fromContext
  return process.env.CLAUDE_CODE_TEAM_NAME
}

export function isTeammate(): boolean {
  const inProcessCtx = getTeammateContext()
  if (inProcessCtx) return true
  if (dynamicTeamContext?.agentId && dynamicTeamContext?.teamName) {
    return true
  }
  return Boolean(
    process.env.CLAUDE_CODE_AGENT_ID && process.env.CLAUDE_CODE_TEAM_NAME,
  )
}

export function getTeammateColor(): string | undefined {
  const inProcessCtx = getTeammateContext()
  if (inProcessCtx) return inProcessCtx.color
  return dynamicTeamContext?.color ?? process.env.CLAUDE_CODE_AGENT_COLOR
}

export function isPlanModeRequired(): boolean {
  const inProcessCtx = getTeammateContext()
  if (inProcessCtx) return inProcessCtx.planModeRequired
  if (dynamicTeamContext !== null) {
    return dynamicTeamContext.planModeRequired
  }
  return isEnvTruthy(process.env.CLAUDE_CODE_PLAN_MODE_REQUIRED)
}

export function isTeamLead(teamContext: unknown): boolean {
  const leadAgentId = extractLeadAgentId(teamContext)
  if (!leadAgentId) {
    return false
  }
  const myAgentId = getAgentId()
  if (myAgentId === leadAgentId) {
    return true
  }
  if (!myAgentId) {
    return true
  }
  return false
}

export function hasActiveInProcessTeammates(appState: AppState): boolean {
  for (const task of Object.values(appState.tasks)) {
    if (task.type === 'in_process_teammate' && task.status === 'running') {
      return true
    }
  }
  return false
}

export function hasWorkingInProcessTeammates(appState: AppState): boolean {
  for (const task of Object.values(appState.tasks)) {
    if (
      task.type === 'in_process_teammate' &&
      task.status === 'running' &&
      !Boolean(task.isIdle)
    ) {
      return true
    }
  }
  return false
}

export function waitForTeammatesToBecomeIdle(
  setAppState: (updater: (prev: AppState) => AppState) => void,
  appState: AppState,
): Promise<void> {
  const workingTaskIds: string[] = []
  for (const [taskId, task] of Object.entries(appState.tasks)) {
    if (
      task.type === 'in_process_teammate' &&
      task.status === 'running' &&
      !Boolean(task.isIdle)
    ) {
      workingTaskIds.push(taskId)
    }
  }

  if (workingTaskIds.length === 0) {
    return Promise.resolve()
  }

  return new Promise<void>(resolve => {
    let remaining = workingTaskIds.length
    const onIdle = (): void => {
      remaining--
      if (remaining <= 0) {
        resolve()
      }
    }

    setAppState(prev => {
      const nextTasks = { ...prev.tasks }
      for (const taskId of workingTaskIds) {
        const task = nextTasks[taskId]
        if (task && task.type === 'in_process_teammate') {
          if (Boolean(task.isIdle) || task.status !== 'running') {
            onIdle()
          } else {
            const prevCallbacks = Array.isArray(task.onIdleCallbacks)
              ? (task.onIdleCallbacks as Array<() => void>)
              : []
            nextTasks[taskId] = {
              ...task,
              onIdleCallbacks: [...prevCallbacks, onIdle],
            }
          }
        } else {
          onIdle()
        }
      }
      return { ...prev, tasks: nextTasks }
    })
  })
}
