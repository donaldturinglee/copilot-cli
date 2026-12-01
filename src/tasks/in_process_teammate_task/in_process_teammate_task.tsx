/**
 * `InProcessTeammateTask`:
 * Manages in-process teammate task lifecycle in `AppState.tasks`, dual
 * `AbortController` separation (per-turn `currentWorkAbortController` vs
 * whole-teammate `abortController`), 50-message UI buffer cap, idle/active
 * transitions (`TeammateIdle` hook), and clean `kill`.
 */

import {
  isTerminalTaskStatus,
  type SetAppState,
  type Task,
  type TaskStateBase,
} from '../../task.js'
import type { ToolUseContext } from '../../tool.js'
import type { Message } from '../../types/message.js'
import { logForDebugging } from '../../utilities/debug.js'
import { executeTeammateIdleHooks } from '../../utilities/hooks.js'
import { createUserMessage } from '../../utilities/messages.js'
import { killInProcessTeammate } from '../../utilities/swarm/spawn_in_process.js'
import { updateTaskState } from '../../utilities/task/framework.js'
import {
  appendCappedMessage,
  type InProcessTeammateTaskState,
  isInProcessTeammateTask,
} from './types.js'

export const InProcessTeammateTask: Task = {
  name: 'InProcessTeammateTask',
  type: 'in_process_teammate',
  async kill(taskId, setAppState) {
    killInProcessTeammate(taskId, setAppState)
  },
}

export function requestTeammateShutdown(
  taskId: string,
  setAppState: SetAppState,
): void {
  updateTaskState<InProcessTeammateTaskState>(taskId, setAppState, task => {
    if (task.status !== 'running' || task.shutdownRequested) {
      return task
    }
    return {
      ...task,
      shutdownRequested: true,
    }
  })
}

/**
 * Aborts only the teammate's current turn (`currentWorkAbortController`) without
 * terminating the teammate's lifecycle (`abortController`).
 */
export function abortTeammateCurrentTurn(
  taskId: string,
  setAppState: SetAppState,
): boolean {
  let aborted = false
  updateTaskState<InProcessTeammateTaskState>(taskId, setAppState, task => {
    if (task.status !== 'running' || !task.currentWorkAbortController) {
      return task
    }
    task.currentWorkAbortController.abort()
    aborted = true
    return task
  })
  return aborted
}

export async function transitionTeammateToIdle(
  taskId: string,
  setAppState: SetAppState,
  options?: { toolUseContext?: ToolUseContext },
): Promise<boolean> {
  let transitioned = false
  let teammateName = ''
  let teamName = ''
  let permissionMode: InProcessTeammateTaskState['permissionMode'] = 'default'
  let callbacksToFire: Array<() => void> = []

  updateTaskState<InProcessTeammateTaskState>(taskId, setAppState, task => {
    if (task.status !== 'running') {
      return task
    }
    if (!task.isIdle) {
      transitioned = true
      teammateName = task.identity.agentName
      teamName = task.identity.teamName
      permissionMode = task.permissionMode
    }
    callbacksToFire = task.onIdleCallbacks ? [...task.onIdleCallbacks] : []
    return {
      ...task,
      isIdle: true,
      onIdleCallbacks: [],
    }
  })

  for (const cb of callbacksToFire) {
    cb()
  }

  if (transitioned && teammateName && teamName) {
    await executeTeammateIdleHooks({
      teammateName,
      teamName,
      permissionMode,
      toolUseContext: options?.toolUseContext,
    })
  }

  return transitioned
}

export function transitionTeammateToActive(
  taskId: string,
  setAppState: SetAppState,
): void {
  updateTaskState<InProcessTeammateTaskState>(taskId, setAppState, task => {
    if (task.status !== 'running' || !task.isIdle) {
      return task
    }
    return {
      ...task,
      isIdle: false,
    }
  })
}

export function appendTeammateMessage(
  taskId: string,
  message: Message,
  setAppState: SetAppState,
): void {
  updateTaskState<InProcessTeammateTaskState>(taskId, setAppState, task => {
    if (task.status !== 'running') {
      return task
    }
    return {
      ...task,
      messages: appendCappedMessage(task.messages, message),
    }
  })
}

export function injectUserMessageToTeammate(
  taskId: string,
  message: string,
  setAppState: SetAppState,
): void {
  updateTaskState<InProcessTeammateTaskState>(taskId, setAppState, task => {
    if (isTerminalTaskStatus(task.status)) {
      logForDebugging(
        `Dropping message for teammate task ${taskId}: task status is "${task.status}"`,
      )
      return task
    }
    return {
      ...task,
      pendingUserMessages: [...task.pendingUserMessages, message],
      messages: appendCappedMessage(
        task.messages,
        createUserMessage({ content: message }),
      ),
    }
  })
}

export function findTeammateTaskByAgentId(
  agentId: string,
  tasks: Record<string, TaskStateBase | { id: string; type: string; status: string }>,
): InProcessTeammateTaskState | undefined {
  let fallback: InProcessTeammateTaskState | undefined
  for (const task of Object.values(tasks)) {
    if (isInProcessTeammateTask(task) && task.identity.agentId === agentId) {
      if (task.status === 'running') {
        return task
      }
      if (!fallback) {
        fallback = task
      }
    }
  }
  return fallback
}

export function getAllInProcessTeammateTasks(
  tasks: Record<string, unknown>,
): InProcessTeammateTaskState[] {
  return Object.values(tasks).filter(isInProcessTeammateTask)
}

export function getRunningTeammatesSorted(
  tasks: Record<string, unknown>,
): InProcessTeammateTaskState[] {
  return getAllInProcessTeammateTasks(tasks)
    .filter(t => t.status === 'running')
    .sort((a, b) =>
      a.identity.agentName.localeCompare(b.identity.agentName),
    )
}
