/**
 * Unified Leader Permission Bridge (`leader_permission_bridge.ts`):
 * - In-process direct routing to the leader's permission queue, updating
 *   `AppState.pendingWorkerRequest` / `AppState.workerSandboxPermissions`
 * - Seamless fallback to disk-synced `~/.copilot/teams/<team>/permissions/`
 *   and mailbox IPC for external pane teammates (`TmuxBackend` / `ITermBackend`)
 */

import type { ContentBlockParam } from '@anthropic-ai/sdk/resources/messages.mjs'
import type { AppState } from '../../state/app_state_store.js'
import type { AnyTool, ToolUseContext } from '../../tool.js'
import type {
  PermissionDecision,
  PermissionResult,
  PermissionUpdate,
  ToolPermissionContext,
} from '../../types/permissions.js'
import { REJECT_MESSAGE } from '../messages.js'
import { applyPermissionUpdates } from '../permissions/permission_update.js'
import {
  isPermissionResponse,
  markMessageAsReadByIndex,
  readMailbox,
} from '../teammate_mailbox.js'
import {
  createPermissionRequest,
  deleteResolvedPermission,
  generateSandboxRequestId,
  type PermissionResolution,
  pollForResponse,
  processMailboxPermissionResponse,
  processSandboxPermissionResponse,
  registerPermissionCallback,
  registerSandboxPermissionCallback,
  sendPermissionRequestViaMailbox,
  sendSandboxPermissionRequestViaMailbox,
  sendSandboxPermissionResponseViaMailbox,
  type SwarmPermissionRequest,
  unregisterPermissionCallback,
  unregisterSandboxPermissionCallback,
  writePermissionRequest,
} from './permission_sync.js'

export interface LeaderToolUseConfirmItem {
  assistantMessage: unknown
  tool: AnyTool
  description: string
  input: Record<string, unknown>
  toolUseContext: ToolUseContext
  toolUseID: string
  permissionResult: PermissionResult
  permissionPromptStartTimeMs: number
  workerBadge?: {
    name: string
    color?: string
  }
  onUserInteraction(): void
  onAbort(): void
  onAllow(
    updatedInput: Record<string, unknown>,
    permissionUpdates: PermissionUpdate[],
    feedback?: string,
    contentBlocks?: ContentBlockParam[],
  ): void | Promise<void>
  onReject(feedback?: string, contentBlocks?: ContentBlockParam[]): void
  recheckPermission(): Promise<void>
}

export type SetToolUseConfirmQueueFn = (
  updater: (prev: LeaderToolUseConfirmItem[]) => LeaderToolUseConfirmItem[],
) => void

export type SetToolPermissionContextFn = (
  context: ToolPermissionContext,
  options?: { preserveMode?: boolean },
) => void

export type LeaderPermissionHandlerFn = (
  request: SwarmPermissionRequest,
) => Promise<PermissionResolution>

let registeredQueueSetter: SetToolUseConfirmQueueFn | null = null
let registeredPermissionContextSetter: SetToolPermissionContextFn | null = null
let registeredDirectPermissionHandler: LeaderPermissionHandlerFn | null = null

export function registerLeaderToolUseConfirmQueue(
  setter: SetToolUseConfirmQueueFn,
): void {
  registeredQueueSetter = setter
}

export function getLeaderToolUseConfirmQueue(): SetToolUseConfirmQueueFn | null {
  return registeredQueueSetter
}

export function unregisterLeaderToolUseConfirmQueue(): void {
  registeredQueueSetter = null
}

export function registerLeaderSetToolPermissionContext(
  setter: SetToolPermissionContextFn,
): void {
  registeredPermissionContextSetter = setter
}

export function getLeaderSetToolPermissionContext(): SetToolPermissionContextFn | null {
  return registeredPermissionContextSetter
}

export function unregisterLeaderSetToolPermissionContext(): void {
  registeredPermissionContextSetter = null
}

export function registerLeaderPermissionHandler(
  handler: LeaderPermissionHandlerFn,
): void {
  registeredDirectPermissionHandler = handler
}

export function getLeaderPermissionHandler(): LeaderPermissionHandlerFn | null {
  return registeredDirectPermissionHandler
}

export function unregisterLeaderPermissionHandler(): void {
  registeredDirectPermissionHandler = null
}

type SetAppStateFn = (updater: (prev: AppState) => AppState) => void

function setPendingWorkerRequestState(
  setAppState: SetAppStateFn | undefined,
  pending: AppState['pendingWorkerRequest'],
): void {
  setAppState?.(prev => ({
    ...prev,
    pendingWorkerRequest: pending,
  }))
}

function clearMatchingPendingWorkerRequest(
  setAppState: SetAppStateFn | undefined,
  toolUseId: string,
): void {
  setAppState?.(prev => {
    if (prev.pendingWorkerRequest?.toolUseId !== toolUseId) {
      return prev
    }
    return {
      ...prev,
      pendingWorkerRequest: null,
    }
  })
}

/**
 * Routes a worker tool permission request through:
 * 1. Registered direct `LeaderPermissionHandlerFn` (in-process fast path)
 * 2. Registered `LeaderToolUseConfirmItem` UI queue (interactive REPL fast path)
 * 3. Disk-synced `~/.copilot/teams/<team>/permissions/` + mailbox fallback
 *    (for external pane teammates or when UI queue is not mounted)
 */
export async function requestLeaderToolPermission(params: {
  workerId: string
  workerName: string
  workerColor?: string
  teamName: string
  tool: AnyTool
  input: Record<string, unknown>
  toolUseId: string
  description: string
  permissionResult: PermissionResult
  suggestions?: unknown[]
  toolUseContext: ToolUseContext
  assistantMessage?: unknown
  abortSignal?: AbortSignal
  pollIntervalMs?: number
  onPermissionWaitMs?: (waitMs: number) => void
}): Promise<PermissionDecision> {
  const {
    workerId,
    workerName,
    workerColor,
    teamName,
    tool,
    input,
    toolUseId,
    description,
    permissionResult,
    suggestions,
    toolUseContext,
    assistantMessage,
    abortSignal,
    pollIntervalMs = 100,
    onPermissionWaitMs,
  } = params

  if (abortSignal?.aborted) {
    return {
      behavior: 'deny',
      message: REJECT_MESSAGE,
      decisionReason: { type: 'other', reason: 'aborted' },
    }
  }

  const startMs = Date.now()
  const setAppState = toolUseContext.setAppState
  setPendingWorkerRequestState(setAppState, {
    toolName: tool.name,
    toolUseId,
    description,
  })

  const finishWait = (): void => {
    clearMatchingPendingWorkerRequest(setAppState, toolUseId)
    onPermissionWaitMs?.(Date.now() - startMs)
  }

  // Path 1: Direct programmatic leader handler
  const directHandler = getLeaderPermissionHandler()
  if (directHandler) {
    const req = createPermissionRequest({
      toolName: tool.name,
      toolUseId,
      input,
      description,
      permissionSuggestions: suggestions,
      teamName,
      workerId,
      workerName,
      workerColor,
    })
    try {
      const resolution = await directHandler(req)
      finishWait()
      if (resolution.decision === 'approved') {
        if (
          resolution.permissionUpdates &&
          resolution.permissionUpdates.length > 0
        ) {
          const setPermCtx = getLeaderSetToolPermissionContext()
          const currentState = toolUseContext.getAppState?.()
          if (setPermCtx && currentState) {
            const updatedCtx = applyPermissionUpdates(
              currentState.toolPermissionContext,
              resolution.permissionUpdates,
            )
            setPermCtx(updatedCtx, { preserveMode: true })
          }
        }
        return {
          behavior: 'allow',
          updatedInput: resolution.updatedInput ?? input,
        }
      }
      return {
        behavior: 'deny',
        message: resolution.feedback
          ? `${REJECT_MESSAGE} Reason: ${resolution.feedback}`
          : REJECT_MESSAGE,
        decisionReason: {
          type: 'other',
          reason: resolution.feedback ?? 'rejected_by_leader',
        },
      }
    } catch (error) {
      finishWait()
      return {
        behavior: 'deny',
        message: error instanceof Error ? error.message : REJECT_MESSAGE,
        decisionReason: { type: 'other', reason: 'leader_bridge_error' },
      }
    }
  }

  // Path 2: Leader interactive ToolUseConfirmQueue
  const setConfirmQueue = getLeaderToolUseConfirmQueue()
  if (setConfirmQueue) {
    return new Promise<PermissionDecision>(resolve => {
      let settled = false
      const onAbort = (): void => {
        if (settled) return
        settled = true
        finishWait()
        setConfirmQueue(queue => queue.filter(q => q.toolUseID !== toolUseId))
        resolve({
          behavior: 'deny',
          message: REJECT_MESSAGE,
          decisionReason: { type: 'other', reason: 'aborted' },
        })
      }

      abortSignal?.addEventListener('abort', onAbort, { once: true })

      const item: LeaderToolUseConfirmItem = {
        assistantMessage,
        tool,
        description,
        input,
        toolUseContext,
        toolUseID: toolUseId,
        permissionResult,
        permissionPromptStartTimeMs: startMs,
        workerBadge: {
          name: workerName,
          color: workerColor,
        },
        onUserInteraction() {},
        onAbort() {
          if (settled) return
          settled = true
          abortSignal?.removeEventListener('abort', onAbort)
          finishWait()
          resolve({
          behavior: 'deny',
          message: REJECT_MESSAGE,
          decisionReason: { type: 'other', reason: 'aborted' },
        })
        },
        onAllow(updatedInput, permissionUpdates, feedback, contentBlocks) {
          if (settled) return
          settled = true
          abortSignal?.removeEventListener('abort', onAbort)
          finishWait()
          if (permissionUpdates.length > 0) {
            const setPermCtx = getLeaderSetToolPermissionContext()
            const currentState = toolUseContext.getAppState?.()
            if (setPermCtx && currentState) {
              const updatedCtx = applyPermissionUpdates(
                currentState.toolPermissionContext,
                permissionUpdates,
              )
              setPermCtx(updatedCtx, { preserveMode: true })
            }
          }
          resolve({
            behavior: 'allow',
            updatedInput,
            acceptFeedback: feedback?.trim() || undefined,
            ...(contentBlocks && contentBlocks.length > 0
              ? { contentBlocks }
              : {}),
          })
        },
        onReject(feedback, contentBlocks) {
          if (settled) return
          settled = true
          abortSignal?.removeEventListener('abort', onAbort)
          finishWait()
          resolve({
            behavior: 'deny',
            message: feedback
              ? `${REJECT_MESSAGE} Reason: ${feedback}`
              : REJECT_MESSAGE,
            decisionReason: {
              type: 'other',
              reason: feedback ?? 'rejected_by_leader',
            },
            ...(contentBlocks && contentBlocks.length > 0
              ? { contentBlocks }
              : {}),
          })
        },
        async recheckPermission() {},
      }

      setConfirmQueue(queue => [...queue, item])
    })
  }

  // Path 3: Disk-synced `~/.copilot/teams/<team>/permissions/` + mailbox fallback
  const request = createPermissionRequest({
    toolName: tool.name,
    toolUseId,
    input,
    description,
    permissionSuggestions: suggestions,
    teamName,
    workerId,
    workerName,
    workerColor,
  })

  await writePermissionRequest(request)
  await sendPermissionRequestViaMailbox(request)

  return new Promise<PermissionDecision>(resolve => {
    let settled = false

    const cleanup = (): void => {
      clearInterval(timer)
      unregisterPermissionCallback(request.id)
      abortSignal?.removeEventListener('abort', onAbort)
    }

    const onAbort = (): void => {
      if (settled) return
      settled = true
      cleanup()
      finishWait()
      resolve({
        behavior: 'deny',
        message: REJECT_MESSAGE,
        decisionReason: { type: 'other', reason: 'aborted' },
      })
    }

    registerPermissionCallback({
      requestId: request.id,
      toolUseId,
      onAllow(updatedInput, _permissionUpdates, _feedback, contentBlocks) {
        if (settled) return
        settled = true
        cleanup()
        finishWait()
        void deleteResolvedPermission(request.id, teamName)
        const finalInput =
          updatedInput && Object.keys(updatedInput).length > 0
            ? updatedInput
            : input
        resolve({
          behavior: 'allow',
          updatedInput: finalInput,
          ...(contentBlocks && contentBlocks.length > 0
            ? { contentBlocks }
            : {}),
        })
      },
      onReject(feedback, contentBlocks) {
        if (settled) return
        settled = true
        cleanup()
        finishWait()
        void deleteResolvedPermission(request.id, teamName)
        resolve({
          behavior: 'deny',
          message: feedback
            ? `${REJECT_MESSAGE} Reason: ${feedback}`
            : REJECT_MESSAGE,
          decisionReason: {
            type: 'other',
            reason: feedback ?? 'rejected_by_leader',
          },
          ...(contentBlocks && contentBlocks.length > 0
            ? { contentBlocks }
            : {}),
        })
      },
    })

    const timer = setInterval(async () => {
      if (settled) return
      if (abortSignal?.aborted) {
        onAbort()
        return
      }

      // Check disk-synced resolved directory
      const diskResponse = await pollForResponse(
        request.id,
        workerName,
        teamName,
      )
      if (diskResponse) {
        processMailboxPermissionResponse({
          requestId: request.id,
          decision:
            diskResponse.decision === 'approved' ? 'approved' : 'rejected',
          feedback: diskResponse.feedback,
          updatedInput: diskResponse.updatedInput,
          permissionUpdates: diskResponse.permissionUpdates,
        })
        return
      }

      // Also check worker mailbox for mailbox-delivered permission_response
      const messages = await readMailbox(workerName, teamName)
      for (let i = 0; i < messages.length; i++) {
        const msg = messages[i]
        if (msg && !msg.read) {
          const parsed = isPermissionResponse(msg.text)
          if (parsed && parsed.request_id === request.id) {
            await markMessageAsReadByIndex(workerName, teamName, i)
            if (parsed.subtype === 'success') {
              processMailboxPermissionResponse({
                requestId: parsed.request_id,
                decision: 'approved',
                updatedInput: parsed.response?.updated_input,
                permissionUpdates: parsed.response?.permission_updates,
              })
            } else {
              processMailboxPermissionResponse({
                requestId: parsed.request_id,
                decision: 'rejected',
                feedback: parsed.error,
              })
            }
            return
          }
        }
      }
    }, pollIntervalMs)
    if (typeof timer.unref === 'function') {
      timer.unref()
    }

    abortSignal?.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * Routes a worker sandbox network host permission request to the leader's
 * `AppState.workerSandboxPermissions` queue (in-process) or mailbox (external).
 */
export async function requestLeaderSandboxPermission(params: {
  host: string
  workerId: string
  workerName: string
  workerColor?: string
  teamName: string
  setAppState?: SetAppStateFn
  abortSignal?: AbortSignal
}): Promise<boolean> {
  const requestId = generateSandboxRequestId()
  const {
    host,
    workerId,
    workerName,
    workerColor,
    teamName,
    setAppState,
    abortSignal,
  } = params

  if (abortSignal?.aborted) {
    return false
  }

  return new Promise<boolean>(resolve => {
    let settled = false

    const finish = (allow: boolean): void => {
      if (settled) return
      settled = true
      unregisterSandboxPermissionCallback(requestId)
      abortSignal?.removeEventListener('abort', onAbort)
      resolve(allow)
    }

    const onAbort = (): void => {
      if (setAppState) {
        setAppState(prev => ({
          ...prev,
          workerSandboxPermissions: {
            ...prev.workerSandboxPermissions,
            queue: prev.workerSandboxPermissions.queue.filter(
              item => item.requestId !== requestId,
            ),
          },
        }))
      }
      finish(false)
    }

    registerSandboxPermissionCallback({
      requestId,
      host,
      resolve: finish,
    })

    abortSignal?.addEventListener('abort', onAbort, { once: true })

    if (setAppState) {
      setAppState(prev => ({
        ...prev,
        workerSandboxPermissions: {
          ...prev.workerSandboxPermissions,
          queue: [
            ...prev.workerSandboxPermissions.queue,
            {
              requestId,
              workerId,
              workerName,
              workerColor,
              host,
              createdAt: Date.now(),
            },
          ],
        },
      }))
    } else {
      void sendSandboxPermissionRequestViaMailbox(host, requestId, teamName)
    }
  })
}

/**
 * Resolves a queued sandbox permission request on the leader, dequeuing from
 * `AppState.workerSandboxPermissions` and notifying either the in-process
 * callback or the external worker's mailbox.
 */
export async function resolveLeaderSandboxPermission(params: {
  requestId: string
  allow: boolean
  setAppState: SetAppStateFn
  teamName?: string
}): Promise<boolean> {
  let targetEntry:
    | AppState['workerSandboxPermissions']['queue'][number]
    | undefined

  params.setAppState(prev => {
    targetEntry = prev.workerSandboxPermissions.queue.find(
      q => q.requestId === params.requestId,
    )
    if (!targetEntry) {
      return prev
    }
    const nextQueue = prev.workerSandboxPermissions.queue.filter(
      q => q.requestId !== params.requestId,
    )
    return {
      ...prev,
      workerSandboxPermissions: {
        ...prev.workerSandboxPermissions,
        queue: nextQueue,
        selectedIndex: Math.min(
          prev.workerSandboxPermissions.selectedIndex,
          Math.max(0, nextQueue.length - 1),
        ),
      },
    }
  })

  if (!targetEntry) {
    return false
  }

  const handledInProcess = processSandboxPermissionResponse({
    requestId: params.requestId,
    host: targetEntry.host,
    allow: params.allow,
  })

  if (!handledInProcess && params.teamName) {
    await sendSandboxPermissionResponseViaMailbox(
      targetEntry.workerName,
      params.requestId,
      targetEntry.host,
      params.allow,
      params.teamName,
    )
  }

  return true
}
