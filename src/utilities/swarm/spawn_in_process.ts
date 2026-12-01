/**
 * Spawns and kills in-process teammates registered in `AppState.tasks`.
 */

import sample from 'lodash-es/sample.js'
import { getSessionId } from '../../bootstrap/state.js'
import { getSpinnerVerbs } from '../../constants/spinner_verbs.js'
import { TURN_COMPLETION_VERBS } from '../../constants/turn_completion_verbs.js'
import type { AppState } from '../../state/app_state_store.js'
import { createTaskStateBase, generateTaskId } from '../../task.js'
import {
  type InProcessTeammateTaskState,
  isInProcessTeammateTask,
  type TeammateIdentity,
} from '../../tasks/in_process_teammate_task/types.js'
import { createAbortController } from '../abort_controller.js'
import { registerCleanup } from '../cleanup_registry.js'
import { getCwd } from '../cwd.js'
import { logForDebugging } from '../debug.js'
import { formatAgentId } from '../peer_address.js'
import { emitTaskTerminatedSdk } from '../sdk_event_queue.js'
import { evictTaskOutput } from '../task/disk_output.js'
import {
  evictTerminalTask,
  registerTask,
  STOPPED_DISPLAY_MS,
} from '../task/framework.js'
import { createTeammateContext, type TeammateContext } from '../teammate_context.js'
import {
  addMemberToTeamFileAsync,
  getAppStateTeamContext,
  removeMemberByAgentId,
} from './team_helpers.js'

type SetAppStateFn = (updater: (prev: AppState) => AppState) => void

export type SpawnContext = {
  setAppState?: SetAppStateFn
  toolUseId?: string
}

export type InProcessSpawnConfig = {
  name: string
  teamName: string
  prompt: string
  color?: string
  planModeRequired: boolean
  model?: string
  cwd?: string
  worktreePath?: string
}

export type InProcessSpawnOutput = {
  success: boolean
  agentId: string
  taskId?: string
  abortController?: AbortController
  teammateContext?: TeammateContext
  error?: string
}

export async function spawnInProcessTeammate(
  config: InProcessSpawnConfig,
  context: SpawnContext,
): Promise<InProcessSpawnOutput> {
  const { name, teamName, prompt, color, planModeRequired, model } = config
  const { setAppState } = context

  const agentId = formatAgentId(name, teamName)
  const taskId = generateTaskId('in_process_teammate')

  if (!setAppState) {
    return {
      success: false,
      agentId,
      error: 'setAppState is required to spawn an in-process teammate',
    }
  }

  try {
    const abortController = createAbortController()
    const parentSessionId = getSessionId()

    const identity: TeammateIdentity = {
      agentId,
      agentName: name,
      teamName,
      color,
      planModeRequired,
      parentSessionId,
    }

    const teammateContext = createTeammateContext({
      agentId,
      agentName: name,
      teamName,
      color,
      planModeRequired,
      parentSessionId,
      abortController,
    })

    const description = `${name}: ${prompt.substring(0, 50)}${prompt.length > 50 ? '...' : ''}`
    const cwd = config.cwd ?? getCwd()

    const taskState: InProcessTeammateTaskState = {
      ...createTaskStateBase(
        taskId,
        'in_process_teammate',
        description,
        context.toolUseId,
      ),
      type: 'in_process_teammate',
      status: 'running',
      identity,
      prompt,
      model,
      abortController,
      awaitingPlanApproval: false,
      spinnerVerb: sample(getSpinnerVerbs()),
      pastTenseVerb: sample(TURN_COMPLETION_VERBS),
      permissionMode: planModeRequired ? 'plan' : 'default',
      isIdle: false,
      shutdownRequested: false,
      lastReportedToolCount: 0,
      lastReportedTokenCount: 0,
      pendingUserMessages: [],
      messages: [],
    }

    const unregisterCleanup = registerCleanup(async () => {
      logForDebugging(`[spawnInProcessTeammate] Cleanup called for ${agentId}`)
      abortController.abort()
    })
    taskState.unregisterCleanup = unregisterCleanup

    registerTask(taskState, setAppState)

    // Sync teammate into AppState.teamContext.teammates if leader has an active teamContext
    setAppState(prev => {
      const existingTeamContext = getAppStateTeamContext(prev)
      if (!existingTeamContext || existingTeamContext.teamName !== teamName) {
        return prev
      }
      if (agentId in existingTeamContext.teammates) {
        return prev
      }
      return {
        ...prev,
        teamContext: {
          ...existingTeamContext,
          teammates: {
            ...existingTeamContext.teammates,
            [agentId]: {
              name,
              agentType: 'teammate',
              color,
              tmuxSessionName: '',
              tmuxPaneId: '',
              cwd,
              worktreePath: config.worktreePath,
              spawnedAt: Date.now(),
            },
          },
        },
      }
    })

    // Ensure teammate is persisted in team config.json if team file exists
    await addMemberToTeamFileAsync(teamName, {
      agentId,
      name,
      agentType: 'teammate',
      model,
      prompt,
      color,
      planModeRequired,
      joinedAt: Date.now(),
      tmuxPaneId: '',
      cwd,
      worktreePath: config.worktreePath,
      subscriptions: [],
      backendType: 'in-process',
      isActive: true,
      mode: planModeRequired ? 'plan' : 'default',
    })

    return {
      success: true,
      agentId,
      taskId,
      abortController,
      teammateContext,
    }
  } catch (error) {
    const msg =
      error instanceof Error ? error.message : 'Unknown error during spawn'
    logForDebugging(`[spawnInProcessTeammate] Failed to spawn ${agentId}: ${msg}`)
    return {
      success: false,
      agentId,
      error: msg,
    }
  }
}

export function killInProcessTeammate(
  taskId: string,
  setAppState: SetAppStateFn,
): boolean {
  let killed = false
  let teamName: string | null = null
  let agentId: string | null = null
  let toolUseId: string | undefined
  let description: string | undefined

  setAppState((prev: AppState) => {
    const task = prev.tasks[taskId]
    if (!isInProcessTeammateTask(task)) {
      return prev
    }

    if (task.status !== 'running') {
      return prev
    }

    teamName = task.identity.teamName
    agentId = task.identity.agentId
    toolUseId = task.toolUseId
    description = task.description

    task.currentWorkAbortController?.abort()
    task.abortController?.abort()
    task.unregisterCleanup?.()

    killed = true
    task.onIdleCallbacks?.forEach(cb => cb())

    let updatedTeamContext = prev.teamContext
    const parsedTeamContext = getAppStateTeamContext(prev)
    if (parsedTeamContext && agentId && agentId in parsedTeamContext.teammates) {
      const { [agentId]: _removed, ...remainingTeammates } =
        parsedTeamContext.teammates
      updatedTeamContext = {
        ...parsedTeamContext,
        teammates: remainingTeammates,
      }
    }

    return {
      ...prev,
      teamContext: updatedTeamContext,
      tasks: {
        ...prev.tasks,
        [taskId]: {
          ...task,
          status: 'killed' as const,
          notified: true,
          endTime: Date.now(),
          onIdleCallbacks: [],
          messages: task.messages?.length
            ? [task.messages[task.messages.length - 1]!]
            : undefined,
          pendingUserMessages: [],
          inProgressToolUseIDs: undefined,
          abortController: undefined,
          unregisterCleanup: undefined,
          currentWorkAbortController: undefined,
        },
      },
    }
  })

  if (teamName && agentId) {
    removeMemberByAgentId(teamName, agentId)
  }

  if (killed) {
    void evictTaskOutput(taskId)
    emitTaskTerminatedSdk(taskId, 'stopped', {
      toolUseId,
      summary: description,
    })
    const timer = setTimeout(
      evictTerminalTask.bind(null, taskId, setAppState),
      STOPPED_DISPLAY_MS,
    )
    if (typeof timer.unref === 'function') {
      timer.unref()
    }
  }

  return killed
}
