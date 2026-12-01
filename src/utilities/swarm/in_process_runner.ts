/**
 * Multi-turn lifecycle runner for in-process teammates (`InProcessBackend`):
 * - Runs within `runWithTeammateContext(teammateContext, ...)` (`AsyncLocalStorage` isolation)
 * - Separates per-turn `currentWorkAbortController` from whole-lifecycle `abortController`
 * - Enforces the 50-message UI cap (`TEAMMATE_MESSAGES_UI_CAP`) on `task.messages`
 *   while retaining full `allMessages` in runner memory
 * - Transitions idle/active states (`TeammateIdle` hooks + `config.json` `isActive` + idle notifications)
 * - Polls mailbox (`shutdown_request` -> `team-lead` -> peer FIFO) & claims unblocked tasks
 * - Routes tool permissions through `requestLeaderToolPermission`
 */

import { IN_PROCESS_TEAMMATE_ALLOWED_TOOLS } from '../../constants/tools.js'
import { TEAMMATE_MESSAGE_TAG } from '../../constants/xml.js'
import { query } from '../../query.js'
import type { AppState } from '../../state/app_state_store.js'
import type { SetAppState } from '../../task.js'
import {
  appendTeammateMessage,
  transitionTeammateToActive,
  transitionTeammateToIdle,
} from '../../tasks/in_process_teammate_task/in_process_teammate_task.js'
import {
  type InProcessTeammateTaskState,
  isInProcessTeammateTask,
  type TeammateIdentity,
} from '../../tasks/in_process_teammate_task/types.js'
import type { AnyTool, ToolUseContext as FullToolUseContext } from '../../tool.js'
import type {
  CanUseToolFn,
  Tool,
  ToolUseContext,
} from '../../types/forward.js'
import type { Message } from '../../types/message.js'
import type { PermissionResult } from '../../types/permissions.js'
import { createChildAbortController } from '../abort_controller.js'
import { logForDebugging } from '../debug.js'
import {
  createUserMessage,
  REJECT_MESSAGE,
} from '../messages.js'
import { emitTaskTerminatedSdk } from '../sdk_event_queue.js'
import { sleep } from '../sleep.js'
import { jsonStringify } from '../slow_operations.js'
import { asSystemPrompt } from '../system_prompt_type.js'
import { evictTaskOutput } from '../task/disk_output.js'
import {
  evictTerminalTask,
  STOPPED_DISPLAY_MS,
  updateTaskState,
} from '../task/framework.js'
import { claimTask, listTasks } from '../tasks.js'
import {
  runWithTeammateContext,
  type TeammateContext,
} from '../teammate_context.js'
import {
  createIdleNotification,
  isModeSetRequest,
  isPermissionResponse,
  isPlanApprovalResponse,
  isSandboxPermissionResponse,
  isShutdownApproved,
  isShutdownRequest,
  markMessageAsReadByIndex,
  readMailbox,
  writeToMailbox,
} from '../teammate_mailbox.js'
import { TEAM_LEAD_NAME } from './constants.js'
import { requestLeaderToolPermission } from './leader_permission_bridge.js'
import {
  processMailboxPermissionResponse,
  processSandboxPermissionResponse,
} from './permission_sync.js'
import {
  getAppStateTeamContext,
  removeMemberByAgentId,
  setMemberActive,
  setMemberMode,
} from './team_helpers.js'
import { resolveTeammateModel } from './teammate_model.js'
import { TEAMMATE_SYSTEM_PROMPT_ADDENDUM } from './teammate_prompt_addendum.js'

export type InProcessTurnExecutorParams = {
  identity: TeammateIdentity
  prompt: string
  allMessages: Message[]
  systemPrompt: string
  abortController: AbortController
  toolUseContext: ToolUseContext
  canUseTool: CanUseToolFn
  model?: string
}

export type InProcessTurnExecutor = (
  params: InProcessTurnExecutorParams,
) => AsyncGenerator<Message, void, unknown>

let registeredTurnExecutor: InProcessTurnExecutor | null = null

export function registerInProcessTurnExecutor(
  executor: InProcessTurnExecutor | null,
): void {
  registeredTurnExecutor = executor
}

export function getInProcessTurnExecutor(): InProcessTurnExecutor | null {
  return registeredTurnExecutor
}

export type InProcessRunnerConfig = {
  identity: TeammateIdentity
  taskId: string
  prompt: string
  model?: string
  systemPrompt?: string
  systemPromptMode?: 'default' | 'replace' | 'append'
  toolUseContext: ToolUseContext
  abortController: AbortController
  teammateContext: TeammateContext
  allowedTools?: string[]
  allowPermissionPrompts?: boolean
  pollIntervalMs?: number
  turnExecutor?: InProcessTurnExecutor
}

export type InProcessRunnerResult = {
  success: boolean
  agentId: string
  messages?: Message[]
  error?: string
}

type WaitResult =
  | { type: 'new_prompt'; prompt: string; isShutdownPrompt?: boolean }
  | { type: 'shutdown' }
  | { type: 'aborted' }

function buildEffectiveSystemPrompt(
  customPrompt: string | undefined,
  mode: 'default' | 'replace' | 'append' | undefined,
): string {
  const addendum = TEAMMATE_SYSTEM_PROMPT_ADDENDUM.trim()
  if (!customPrompt) {
    return addendum
  }
  if (mode === 'replace') {
    return `${customPrompt}\n\n${addendum}`
  }
  return `${customPrompt}\n\n${addendum}`
}

function formatMailboxPromptMessage(params: {
  from: string
  text: string
  color?: string
  summary?: string
}): string {
  const colorAttr = params.color ? ` color="${params.color}"` : ''
  const summaryAttr = params.summary
    ? ` summary=${jsonStringify(params.summary)}`
    : ''
  return `<${TEAMMATE_MESSAGE_TAG} teammate_id="${params.from}"${colorAttr}${summaryAttr}>\n${params.text}\n</${TEAMMATE_MESSAGE_TAG}>`
}

function getContextSetAppState(
  toolUseContext: ToolUseContext,
): SetAppState | undefined {
  const candidate = (toolUseContext as FullToolUseContext).setAppState
  return typeof candidate === 'function' ? candidate : undefined
}

function getContextGetAppState(
  toolUseContext: ToolUseContext,
): (() => AppState) | undefined {
  const candidate = (toolUseContext as FullToolUseContext).getAppState
  return typeof candidate === 'function' ? candidate : undefined
}

const TEAMMATE_COORDINATION_TOOLS: ReadonlySet<string> = new Set([
  'SendMessage',
  'TaskCreate',
  'TaskGet',
  'TaskList',
  'TaskUpdate',
])

function filterAllowedTeammateTools(
  tools: readonly Tool[] | undefined,
  extraAllowedTools?: string[],
): Tool[] {
  if (!tools || tools.length === 0) {
    return []
  }
  const extraSet = new Set(extraAllowedTools ?? [])
  return tools.filter(
    tool =>
      IN_PROCESS_TEAMMATE_ALLOWED_TOOLS.has(tool.name) ||
      TEAMMATE_COORDINATION_TOOLS.has(tool.name) ||
      extraSet.has(tool.name) ||
      tool.name.startsWith('mcp__'),
  )
}

function createTeammateCanUseTool(params: {
  identity: TeammateIdentity
  taskId: string
  allowPermissionPrompts: boolean
  toolUseContext: ToolUseContext
  workAbortController: AbortController
}): CanUseToolFn {
  const {
    identity,
    allowPermissionPrompts,
    toolUseContext,
    workAbortController,
  } = params

  return async (
    rawTool: unknown,
    input: Record<string, unknown>,
    callContext: ToolUseContext,
    assistantMessage: unknown,
    toolUseId: string,
  ): Promise<PermissionResult> => {
    const tool = rawTool as AnyTool
    const fullContext = callContext as FullToolUseContext

    let baseResult: PermissionResult = {
      behavior: 'allow',
      updatedInput: input,
    }

    if (typeof tool.checkPermissions === 'function') {
      baseResult = await tool.checkPermissions(input, fullContext)
    }

    if (baseResult.behavior === 'allow' || baseResult.behavior === 'deny') {
      return baseResult
    }

    if (!allowPermissionPrompts) {
      return {
        behavior: 'deny',
        message:
          baseResult.message ||
          `Tool ${tool.name} requires interactive approval which is disabled for this teammate.`,
        decisionReason: {
          type: 'other',
          reason: 'teammate_prompts_disabled',
        },
      }
    }

    const decision = await requestLeaderToolPermission({
      workerId: identity.agentId,
      workerName: identity.agentName,
      workerColor: identity.color,
      teamName: identity.teamName,
      tool,
      input,
      toolUseId,
      description: baseResult.message || `Allow ${tool.name}`,
      permissionResult: baseResult,
      suggestions: baseResult.suggestions,
      toolUseContext: fullContext.setAppState
        ? fullContext
        : (toolUseContext as FullToolUseContext),
      assistantMessage,
      abortSignal: workAbortController.signal,
    })

    if (decision.behavior === 'allow') {
      return {
        behavior: 'allow',
        updatedInput: decision.updatedInput ?? input,
      }
    }

    return {
      behavior: 'deny',
      message: decision.message ?? REJECT_MESSAGE,
      decisionReason: {
        type: 'other',
        reason: decision.message ?? 'rejected_by_leader',
      },
    }
  }
}

async function* defaultQueryTurnExecutor(
  params: InProcessTurnExecutorParams & { allowedTools?: string[] },
): AsyncGenerator<Message, void, unknown> {
  const fullCtx = params.toolUseContext as FullToolUseContext
  const existingOptions = fullCtx.options
  const filteredTools = filterAllowedTeammateTools(
    existingOptions?.tools as readonly Tool[] | undefined,
    params.allowedTools,
  )

  const turnToolUseContext: ToolUseContext = {
    ...params.toolUseContext,
    abortController: params.abortController,
    messages: params.allMessages,
    options: {
      ...(existingOptions ?? {}),
      tools: filteredTools,
      mainLoopModel: resolveTeammateModel(
        params.model ?? existingOptions?.mainLoopModel,
      ),
    },
  }

  const eventStream = query({
    messages: params.allMessages,
    systemPrompt: asSystemPrompt([params.systemPrompt]),
    userContext: {},
    systemContext: {},
    canUseTool: params.canUseTool,
    toolUseContext: turnToolUseContext,
    querySource: 'agent:default',
  })

  for await (const event of eventStream) {
    if (
      event.type === 'assistant' ||
      event.type === 'user' ||
      event.type === 'system' ||
      event.type === 'attachment' ||
      event.type === 'progress'
    ) {
      yield event as Message
    }
  }
}

async function tryClaimNextTask(
  teamName: string,
  agentName: string,
): Promise<string | null> {
  try {
    const tasks = await listTasks(teamName)
    const completedIds = new Set(
      tasks.filter(t => t.status === 'completed').map(t => t.id),
    )

    for (const candidate of tasks) {
      if (candidate.status !== 'pending' || candidate.owner) {
        continue
      }
      const unresolvedBlockers = candidate.blockedBy.filter(
        id => !completedIds.has(id),
      )
      if (unresolvedBlockers.length > 0) {
        continue
      }
      const claimResult = await claimTask(teamName, candidate.id, agentName)
      if (claimResult.success) {
        return `You have claimed task #${candidate.id}: "${candidate.subject}"\n\nDescription:\n${candidate.description}\n\nMark it in_progress with TaskUpdate when starting and completed when finished.`
      }
    }
  } catch (error) {
    logForDebugging(
      `[inProcessRunner] Error checking claimable tasks for ${agentName}: ${error}`,
    )
  }
  return null
}

function popPendingUserMessage(
  taskId: string,
  getAppState: (() => AppState) | undefined,
  setAppState: SetAppState | undefined,
): string | undefined {
  if (!getAppState || !setAppState) {
    return undefined
  }
  const state = getAppState()
  const task = state.tasks[taskId]
  if (!isInProcessTeammateTask(task) || task.pendingUserMessages.length === 0) {
    return undefined
  }

  let popped: string | undefined
  updateTaskState<InProcessTeammateTaskState>(taskId, setAppState, current => {
    if (current.pendingUserMessages.length === 0) {
      return current
    }
    const [first, ...rest] = current.pendingUserMessages
    popped = first
    return {
      ...current,
      pendingUserMessages: rest,
    }
  })
  return popped
}

async function waitForNextPromptOrShutdown(params: {
  identity: TeammateIdentity
  taskId: string
  abortController: AbortController
  getAppState: (() => AppState) | undefined
  setAppState: SetAppState | undefined
  pollIntervalMs: number
}): Promise<WaitResult> {
  const {
    identity,
    taskId,
    abortController,
    getAppState,
    setAppState,
    pollIntervalMs,
  } = params

  while (!abortController.signal.aborted) {
    // 1. Direct user message injected from UI
    const directMessage = popPendingUserMessage(taskId, getAppState, setAppState)
    if (directMessage !== undefined) {
      return { type: 'new_prompt', prompt: directMessage }
    }

    // 2. Check mailbox for control & prompt messages
    const allInboxMessages = await readMailbox(
      identity.agentName,
      identity.teamName,
    )

    let shutdownCandidate: { index: number; formatted: string } | null = null
    let leadCandidate: { index: number; formatted: string } | null = null
    let peerCandidate: { index: number; formatted: string } | null = null

    for (let i = 0; i < allInboxMessages.length; i++) {
      const msg = allInboxMessages[i]!
      if (msg.read) {
        continue
      }

      // Handle control-plane responses inline without consuming a model turn
      const permResp = isPermissionResponse(msg.text)
      if (permResp) {
        await markMessageAsReadByIndex(identity.agentName, identity.teamName, i)
        processMailboxPermissionResponse({
          requestId: permResp.request_id,
          decision: permResp.subtype === 'success' ? 'approved' : 'rejected',
          feedback: permResp.subtype === 'error' ? permResp.error : undefined,
          updatedInput:
            permResp.subtype === 'success'
              ? permResp.response?.updated_input
              : undefined,
          permissionUpdates:
            permResp.subtype === 'success'
              ? permResp.response?.permission_updates
              : undefined,
        })
        continue
      }

      const sandboxResp = isSandboxPermissionResponse(msg.text)
      if (sandboxResp) {
        await markMessageAsReadByIndex(identity.agentName, identity.teamName, i)
        processSandboxPermissionResponse(sandboxResp)
        continue
      }

      const modeReq = isModeSetRequest(msg.text)
      if (modeReq) {
        await markMessageAsReadByIndex(identity.agentName, identity.teamName, i)
        if (setAppState) {
          updateTaskState<InProcessTeammateTaskState>(
            taskId,
            setAppState,
            task => ({
              ...task,
              permissionMode: modeReq.mode as InProcessTeammateTaskState['permissionMode'],
            }),
          )
        }
        await setMemberMode(
          identity.teamName,
          identity.agentName,
          modeReq.mode as InProcessTeammateTaskState['permissionMode'],
        )
        continue
      }

      const planResp = isPlanApprovalResponse(msg.text)
      if (planResp) {
        await markMessageAsReadByIndex(identity.agentName, identity.teamName, i)
        if (setAppState) {
          updateTaskState<InProcessTeammateTaskState>(
            taskId,
            setAppState,
            task => ({
              ...task,
              awaitingPlanApproval: false,
              permissionMode: planResp.approved ? 'default' : task.permissionMode,
            }),
          )
        }
        const formatted = formatMailboxPromptMessage({
          from: msg.from,
          text: msg.text,
          color: msg.color,
          summary: msg.summary,
        })
        return { type: 'new_prompt', prompt: formatted }
      }

      const shutdownApproved = isShutdownApproved(msg.text)
      if (shutdownApproved) {
        await markMessageAsReadByIndex(identity.agentName, identity.teamName, i)
        return { type: 'shutdown' }
      }

      const shutdownReq = isShutdownRequest(msg.text)
      if (shutdownReq && !shutdownCandidate) {
        shutdownCandidate = {
          index: i,
          formatted: formatMailboxPromptMessage({
            from: msg.from,
            text: msg.text,
            color: msg.color,
            summary: msg.summary ?? 'Shutdown request',
          }),
        }
        continue
      }

      if (msg.from === TEAM_LEAD_NAME && !leadCandidate) {
        leadCandidate = {
          index: i,
          formatted: formatMailboxPromptMessage({
            from: msg.from,
            text: msg.text,
            color: msg.color,
            summary: msg.summary,
          }),
        }
        continue
      }

      if (!peerCandidate) {
        peerCandidate = {
          index: i,
          formatted: formatMailboxPromptMessage({
            from: msg.from,
            text: msg.text,
            color: msg.color,
            summary: msg.summary,
          }),
        }
      }
    }

    const chosen = shutdownCandidate ?? leadCandidate ?? peerCandidate
    if (chosen) {
      await markMessageAsReadByIndex(
        identity.agentName,
        identity.teamName,
        chosen.index,
      )
      if (shutdownCandidate && chosen === shutdownCandidate && setAppState) {
        updateTaskState<InProcessTeammateTaskState>(
          taskId,
          setAppState,
          task => ({
            ...task,
            shutdownRequested: true,
          }),
        )
      }
      return {
        type: 'new_prompt',
        prompt: chosen.formatted,
        isShutdownPrompt: Boolean(
          shutdownCandidate && chosen === shutdownCandidate,
        ),
      }
    }

    // 3. Check shared task board for unblocked unassigned tasks
    const claimedTaskPrompt = await tryClaimNextTask(
      identity.teamName,
      identity.agentName,
    )
    if (claimedTaskPrompt) {
      return { type: 'new_prompt', prompt: claimedTaskPrompt }
    }

    await sleep(pollIntervalMs, abortController.signal, {
      unref: true,
    })
  }

  return { type: 'aborted' }
}

function finalizeTeammateTask(params: {
  taskId: string
  identity: TeammateIdentity
  status: 'completed' | 'failed' | 'killed'
  error?: string
  setAppState: SetAppState | undefined
}): void {
  const { taskId, identity, status, error, setAppState } = params
  if (!setAppState) {
    return
  }

  let toolUseId: string | undefined
  let description: string | undefined
  let didUpdate = false

  setAppState(prev => {
    const task = prev.tasks[taskId]
    if (!isInProcessTeammateTask(task) || task.status !== 'running') {
      return prev
    }

    didUpdate = true
    toolUseId = task.toolUseId
    description = task.description
    task.unregisterCleanup?.()
    task.onIdleCallbacks?.forEach(cb => cb())

    let updatedTeamContext = prev.teamContext
    const parsedTeamContext = getAppStateTeamContext(prev)
    if (
      parsedTeamContext &&
      identity.agentId in parsedTeamContext.teammates
    ) {
      const { [identity.agentId]: _removed, ...remaining } =
        parsedTeamContext.teammates
      updatedTeamContext = {
        ...parsedTeamContext,
        teammates: remaining,
      }
    }

    return {
      ...prev,
      teamContext: updatedTeamContext,
      tasks: {
        ...prev.tasks,
        [taskId]: {
          ...task,
          status,
          error,
          isIdle: true,
          notified: true,
          endTime: Date.now(),
          onIdleCallbacks: [],
          pendingUserMessages: [],
          inProgressToolUseIDs: undefined,
          abortController: undefined,
          unregisterCleanup: undefined,
          currentWorkAbortController: undefined,
        },
      },
    }
  })

  if (didUpdate) {
    removeMemberByAgentId(identity.teamName, identity.agentId)
    void evictTaskOutput(taskId)
    const sdkStatus =
      status === 'completed'
        ? 'completed'
        : status === 'failed'
          ? 'failed'
          : 'stopped'
    emitTaskTerminatedSdk(taskId, sdkStatus, {
      toolUseId,
      summary: error ? `${description ?? ''} (${error})` : description,
    })
    const timer = setTimeout(
      evictTerminalTask.bind(null, taskId, setAppState),
      STOPPED_DISPLAY_MS,
    )
    if (typeof timer.unref === 'function') {
      timer.unref()
    }
  }
}

export async function runInProcessTeammate(
  config: InProcessRunnerConfig,
): Promise<InProcessRunnerResult> {
  const {
    identity,
    taskId,
    model,
    systemPrompt,
    systemPromptMode,
    toolUseContext,
    abortController,
    teammateContext,
    allowedTools,
    allowPermissionPrompts = true,
    pollIntervalMs = 200,
    turnExecutor,
  } = config

  const setAppState = getContextSetAppState(toolUseContext)
  const getAppState = getContextGetAppState(toolUseContext)
  const effectiveSystemPrompt = buildEffectiveSystemPrompt(
    systemPrompt,
    systemPromptMode,
  )

  return runWithTeammateContext(teammateContext, async () => {
    const allMessages: Message[] = []
    let currentPrompt = config.prompt

    try {
      while (!abortController.signal.aborted) {
        const workAbortController = createChildAbortController(abortController)

        if (setAppState) {
          updateTaskState<InProcessTeammateTaskState>(
            taskId,
            setAppState,
            task => ({
              ...task,
              currentWorkAbortController: workAbortController,
              isIdle: false,
            }),
          )
        }

        await setMemberActive(identity.teamName, identity.agentName, true)

        const userMsg = createUserMessage({ content: currentPrompt })
        allMessages.push(userMsg)
        if (setAppState) {
          appendTeammateMessage(taskId, userMsg, setAppState)
        }

        const canUseTool = createTeammateCanUseTool({
          identity,
          taskId,
          allowPermissionPrompts,
          toolUseContext,
          workAbortController,
        })

        const activeExecutor = turnExecutor ?? registeredTurnExecutor
        try {
          const messageGenerator = activeExecutor
            ? activeExecutor({
                identity,
                prompt: currentPrompt,
                allMessages,
                systemPrompt: effectiveSystemPrompt,
                abortController: workAbortController,
                toolUseContext,
                canUseTool,
                model,
              })
            : defaultQueryTurnExecutor({
                identity,
                prompt: currentPrompt,
                allMessages,
                systemPrompt: effectiveSystemPrompt,
                abortController: workAbortController,
                toolUseContext,
                canUseTool,
                model,
                allowedTools,
              })

          for await (const yieldedMessage of messageGenerator) {
            allMessages.push(yieldedMessage)
            if (setAppState) {
              appendTeammateMessage(taskId, yieldedMessage, setAppState)
            }
            if (workAbortController.signal.aborted) {
              break
            }
          }
        } catch (turnError) {
          if (!workAbortController.signal.aborted) {
            throw turnError
          }
          logForDebugging(
            `[inProcessRunner] Turn aborted for ${identity.agentId}`,
          )
        } finally {
          if (setAppState) {
            updateTaskState<InProcessTeammateTaskState>(
              taskId,
              setAppState,
              task => ({
                ...task,
                currentWorkAbortController: undefined,
              }),
            )
          }
        }

        if (abortController.signal.aborted) {
          break
        }

        // Check if teammate sent a shutdown_approved during this turn (which aborts lifecycle or marks shutdown)
        if (getAppState) {
          const latestTask = getAppState().tasks[taskId]
          if (!latestTask || latestTask.status !== 'running') {
            break
          }
        }

        // Transition to idle: update config.json, fire TeammateIdle hook, notify team-lead
        await setMemberActive(identity.teamName, identity.agentName, false)
        if (setAppState) {
          await transitionTeammateToIdle(taskId, setAppState, {
            toolUseContext: toolUseContext as FullToolUseContext,
          })
        }

        await writeToMailbox(
          TEAM_LEAD_NAME,
          {
            from: identity.agentName,
            text: jsonStringify(
              createIdleNotification(identity.agentName, {
                summary: `${identity.agentName} is idle`,
              }),
            ),
            timestamp: new Date().toISOString(),
            color: identity.color,
          },
          identity.teamName,
        )

        const waitOutcome = await waitForNextPromptOrShutdown({
          identity,
          taskId,
          abortController,
          getAppState,
          setAppState,
          pollIntervalMs,
        })

        if (
          waitOutcome.type === 'shutdown' ||
          waitOutcome.type === 'aborted'
        ) {
          break
        }

        if (setAppState) {
          transitionTeammateToActive(taskId, setAppState)
        }
        currentPrompt = waitOutcome.prompt
      }

      const finalStatus = abortController.signal.aborted
        ? 'killed'
        : 'completed'
      finalizeTeammateTask({
        taskId,
        identity,
        status: finalStatus,
        setAppState,
      })

      return {
        success: true,
        agentId: identity.agentId,
        messages: allMessages,
      }
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : String(error)
      logForDebugging(
        `[inProcessRunner] Unhandled error in ${identity.agentId}: ${errMsg}`,
        { level: 'error' },
      )
      finalizeTeammateTask({
        taskId,
        identity,
        status: 'failed',
        error: errMsg,
        setAppState,
      })
      return {
        success: false,
        agentId: identity.agentId,
        messages: allMessages,
        error: errMsg,
      }
    }
  })
}

export function startInProcessTeammate(config: InProcessRunnerConfig): void {
  void runInProcessTeammate(config).catch(error => {
    logForDebugging(
      `[startInProcessTeammate] Background error for ${config.identity.agentId}: ${error}`,
      { level: 'error' },
    )
  })
}
