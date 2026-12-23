/**
 * Coordinator / Leader permission delegation queue & handler:
 * Manages subordinate worker tool & sandbox host permission requests,
 * synchronizing `AppState.workerSandboxPermissions` and
 * `AppState.pendingWorkerRequest` and resolving promises when the leader
 * approves or denies.
 */

import type { AppState } from '../../../state/app_state_store.js'
import type { AnyTool, ToolUseContext } from '../../../tool.js'
import type { CanUseToolFn } from '../../../types/forward.js'
import type { AssistantMessage } from '../../../types/message.js'
import type {
  PermissionDecision,
  PermissionUpdate,
} from '../../../types/permissions.js'
import {
  createDenialTrackingState,
  recordDenial,
  recordSuccess,
} from '../../../utilities/permissions/denial_tracking.js'
import { hasPermissionsToUseTool } from '../../../utilities/permissions/permissions.js'
import { applyPermissionUpdates } from '../../../utilities/permissions/rule_matching.js'
import { logPermissionDecision } from '../permission_logging.js'

export interface CoordinatorWorkerPermissionItem {
  requestId: string
  kind: 'tool' | 'sandbox'
  workerId: string
  workerName: string
  workerColor?: string
  toolName?: string
  toolUseId?: string
  description: string
  host: string
  input: Record<string, unknown>
  createdAt: number
}

export interface CoordinatorResolutionInput {
  approved: boolean
  updatedInput?: Record<string, unknown>
  updatedPermissions?: PermissionUpdate[]
  feedback?: string
}

export interface CoordinatorPermissionQueueOptions {
  getAppState?: () => AppState
  setAppState?: (updater: (prev: AppState) => AppState) => void
}

type PendingQueueRecord = {
  item: CoordinatorWorkerPermissionItem
  resolve: (resolution: CoordinatorResolutionInput) => void
  cleanup: () => void
}

function createDelegatableWorkerContext(
  context: ToolUseContext,
): ToolUseContext {
  const existingOptions = context.options
  const currentAppState = context.getAppState?.()
  return {
    ...context,
    options: existingOptions
      ? { ...existingOptions, isNonInteractiveSession: false }
      : { isNonInteractiveSession: false },
    getAppState: currentAppState
      ? () => {
          const live = context.getAppState!()
          if (!live.toolPermissionContext.shouldAvoidPermissionPrompts) {
            return live
          }
          return {
            ...live,
            toolPermissionContext: {
              ...live.toolPermissionContext,
              shouldAvoidPermissionPrompts: false,
            },
          }
        }
      : undefined,
  }
}

export class CoordinatorPermissionQueue {
  private readonly pending = new Map<string, PendingQueueRecord>()
  private readonly setAppState?: (updater: (prev: AppState) => AppState) => void
  private seq = 0

  constructor(options?: CoordinatorPermissionQueueOptions) {
    this.setAppState = options?.setAppState
  }

  private nextId(prefix: string): string {
    return `${prefix}-${++this.seq}`
  }

  private syncAppState(
    extraUpdater?: (prev: AppState) => Partial<AppState>,
  ): void {
    if (!this.setAppState) return

    const items = this.getPendingItems()
    const headToolItem = items.find(i => i.kind === 'tool')
    const queueEntries = items.map(item => ({
      requestId: item.requestId,
      workerId: item.workerId,
      workerName: item.workerName,
      workerColor: item.workerColor,
      host: item.host,
      createdAt: item.createdAt,
    }))

    this.setAppState(prev => {
      const clampedIndex = Math.min(
        prev.workerSandboxPermissions.selectedIndex,
        Math.max(0, queueEntries.length - 1),
      )
      const extra = extraUpdater ? extraUpdater(prev) : {}
      return {
        ...prev,
        ...extra,
        workerSandboxPermissions: {
          queue: queueEntries,
          selectedIndex: clampedIndex,
        },
        pendingWorkerRequest:
          headToolItem && headToolItem.toolName && headToolItem.toolUseId
            ? {
                toolName: headToolItem.toolName,
                toolUseId: headToolItem.toolUseId,
                description: headToolItem.description,
              }
            : null,
      }
    })
  }

  enqueueToolRequest(params: {
    requestId?: string
    workerId: string
    workerName: string
    workerColor?: string
    toolName: string
    toolUseId: string
    description: string
    host?: string
    input: Record<string, unknown>
    signal?: AbortSignal
  }): Promise<CoordinatorResolutionInput> {
    if (params.signal?.aborted) {
      return Promise.resolve({
        approved: false,
        feedback: 'Worker request aborted before queueing.',
      })
    }

    const requestId = params.requestId ?? this.nextId('coord-tool')
    const item: CoordinatorWorkerPermissionItem = {
      requestId,
      kind: 'tool',
      workerId: params.workerId,
      workerName: params.workerName,
      workerColor: params.workerColor,
      toolName: params.toolName,
      toolUseId: params.toolUseId,
      description: params.description,
      host: params.host ?? `${params.toolName}: ${params.description}`,
      input: params.input,
      createdAt: Date.now(),
    }

    return new Promise<CoordinatorResolutionInput>(resolve => {
      const onAbort = (): void => {
        if (!this.pending.has(requestId)) return
        this.pending.delete(requestId)
        this.syncAppState()
        resolve({
          approved: false,
          feedback: 'Worker permission request aborted.',
        })
      }

      params.signal?.addEventListener('abort', onAbort, { once: true })

      this.pending.set(requestId, {
        item,
        resolve,
        cleanup: () => {
          params.signal?.removeEventListener('abort', onAbort)
        },
      })

      this.syncAppState()
    })
  }

  enqueueSandboxRequest(params: {
    requestId?: string
    workerId: string
    workerName: string
    workerColor?: string
    host: string
    description?: string
    signal?: AbortSignal
  }): Promise<boolean> {
    if (params.signal?.aborted) {
      return Promise.resolve(false)
    }

    const requestId = params.requestId ?? this.nextId('coord-sandbox')
    const item: CoordinatorWorkerPermissionItem = {
      requestId,
      kind: 'sandbox',
      workerId: params.workerId,
      workerName: params.workerName,
      workerColor: params.workerColor,
      description: params.description ?? `Network access to ${params.host}`,
      host: params.host,
      input: { host: params.host },
      createdAt: Date.now(),
    }

    return new Promise<boolean>(resolve => {
      const onAbort = (): void => {
        if (!this.pending.has(requestId)) return
        this.pending.delete(requestId)
        this.syncAppState()
        resolve(false)
      }

      params.signal?.addEventListener('abort', onAbort, { once: true })

      this.pending.set(requestId, {
        item,
        resolve: res => resolve(res.approved),
        cleanup: () => {
          params.signal?.removeEventListener('abort', onAbort)
        },
      })

      this.syncAppState()
    })
  }

  resolve(requestId: string, resolution: CoordinatorResolutionInput): boolean {
    const record = this.pending.get(requestId)
    if (!record) {
      return false
    }

    this.pending.delete(requestId)
    record.cleanup()

    this.syncAppState(prev => {
      if (resolution.approved) {
        return {
          ...(resolution.updatedPermissions &&
          resolution.updatedPermissions.length > 0
            ? {
                toolPermissionContext: applyPermissionUpdates(
                  prev.toolPermissionContext,
                  resolution.updatedPermissions,
                ),
              }
            : {}),
          denialTracking: recordSuccess(
            prev.denialTracking ?? createDenialTrackingState(),
          ),
        }
      }
      return {
        denialTracking: recordDenial(
          prev.denialTracking ?? createDenialTrackingState(),
        ),
      }
    })

    record.resolve(resolution)
    return true
  }

  approve(
    requestId: string,
    options?: {
      updatedInput?: Record<string, unknown>
      updatedPermissions?: PermissionUpdate[]
      feedback?: string
    },
  ): boolean {
    return this.resolve(requestId, {
      approved: true,
      updatedInput: options?.updatedInput,
      updatedPermissions: options?.updatedPermissions,
      feedback: options?.feedback,
    })
  }

  deny(requestId: string, feedback?: string): boolean {
    return this.resolve(requestId, {
      approved: false,
      feedback,
    })
  }

  resolveCurrent(approved: boolean, feedback?: string): boolean {
    const current = this.getCurrentItem()
    if (!current) return false
    return this.resolve(current.requestId, { approved, feedback })
  }

  getPendingItems(): CoordinatorWorkerPermissionItem[] {
    return Array.from(this.pending.values(), entry => entry.item)
  }

  getCurrentItem(): CoordinatorWorkerPermissionItem | null {
    const first = this.pending.values().next()
    return first.done ? null : first.value.item
  }

  size(): number {
    return this.pending.size
  }

  clear(feedback = 'Coordinator permission queue cleared.'): void {
    const records = Array.from(this.pending.values())
    this.pending.clear()
    this.syncAppState()
    for (const rec of records) {
      rec.cleanup()
      rec.resolve({ approved: false, feedback })
    }
  }
}

export interface CreateCoordinatorPermissionHandlerOptions {
  queue: CoordinatorPermissionQueue
  workerId?: string
  workerName?: string
  workerColor?: string
}

/**
 * Builds a `CanUseToolFn` for subordinate coordinator workers that evaluates
 * standard permissions first and routes `'ask'` decisions through
 * `CoordinatorPermissionQueue`.
 */
export function createCoordinatorPermissionHandler(
  options: CreateCoordinatorPermissionHandlerOptions,
): CanUseToolFn {
  return async (
    tool,
    input,
    toolUseContext,
    assistantMessage,
    toolUseId,
  ): Promise<PermissionDecision<Record<string, unknown>>> => {
    const typedTool = tool as AnyTool
    const typedContext = toolUseContext as ToolUseContext
    const typedAssistant = assistantMessage as AssistantMessage | undefined
    const evalContext = createDelegatableWorkerContext(typedContext)

    const decision = await hasPermissionsToUseTool(
      typedTool,
      input,
      evalContext,
      typedAssistant,
      toolUseId,
    )

    if (decision.behavior !== 'ask') {
      logPermissionDecision(typedTool.name, decision)
      return decision
    }

    const workerId = options.workerId ?? typedContext.agentId ?? 'worker'
    const workerName = options.workerName ?? typedContext.agentType ?? workerId
    const effectiveInput = decision.updatedInput ?? input

    const resolution = await options.queue.enqueueToolRequest({
      workerId,
      workerName,
      workerColor: options.workerColor,
      toolName: typedTool.name,
      toolUseId,
      description: decision.message,
      input: effectiveInput,
      signal: typedContext.abortController.signal,
    })

    if (resolution.approved) {
      if (resolution.updatedPermissions?.length) {
        typedContext.setAppState?.(prev => ({
          ...prev,
          toolPermissionContext: applyPermissionUpdates(
            prev.toolPermissionContext,
            resolution.updatedPermissions!,
          ),
        }))
      }
      const allowDecision: PermissionDecision<Record<string, unknown>> = {
        behavior: 'allow',
        updatedInput: resolution.updatedInput ?? effectiveInput,
        acceptFeedback: resolution.feedback,
        decisionReason: {
          type: 'asyncAgent',
          reason: 'approved_by_coordinator',
        },
        toolUseId,
      }
      logPermissionDecision(typedTool.name, allowDecision)
      return allowDecision
    }

    const denyDecision: PermissionDecision<Record<string, unknown>> = {
      behavior: 'deny',
      message:
        resolution.feedback ??
        `Coordinator denied permission for ${typedTool.name}.`,
      decisionReason: {
        type: 'asyncAgent',
        reason: resolution.feedback ?? 'denied_by_coordinator',
      },
      toolUseId,
    }
    logPermissionDecision(typedTool.name, denyDecision)
    return denyDecision
  }
}
