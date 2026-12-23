/**
 * Background Swarm Worker permission delegation handler:
 * Delegates `'ask'` permission decisions to the swarm leader via an injected
 * `sendRequestToLeader` mailbox/IPC transport callback, failing closed to
 * `'deny'` on timeout, abort, or transport failure.
 */

import type { AnyTool, ToolUseContext } from '../../../tool.js'
import type { CanUseToolFn } from '../../../types/forward.js'
import type { AssistantMessage } from '../../../types/message.js'
import type {
  PermissionDecision,
  PermissionUpdate,
} from '../../../types/permissions.js'
import { hasPermissionsToUseTool } from '../../../utilities/permissions/permissions.js'
import { applyPermissionUpdates } from '../../../utilities/permissions/rule_matching.js'
import { logPermissionDecision } from '../permission_logging.js'

export const DEFAULT_SWARM_PERMISSION_TIMEOUT_MS = 30_000

export interface SwarmWorkerPermissionTransportRequest {
  requestId: string
  workerId: string
  workerName: string
  workerColor?: string
  teamName?: string
  toolName: string
  toolUseId: string
  description: string
  input: Record<string, unknown>
  suggestions?: PermissionUpdate[]
}

export type SwarmWorkerPermissionTransportResponse =
  | {
      approved: true
      updatedInput?: Record<string, unknown>
      updatedPermissions?: PermissionUpdate[]
      feedback?: string
    }
  | {
      approved: false
      feedback?: string
    }

export interface CreateSwarmWorkerPermissionHandlerOptions {
  workerId: string
  workerName: string
  workerColor?: string
  teamName?: string
  timeoutMs?: number
  sendRequestToLeader: (
    request: SwarmWorkerPermissionTransportRequest,
    signal: AbortSignal,
  ) => Promise<SwarmWorkerPermissionTransportResponse>
}

let swarmReqSeq = 0

function createSwarmDelegatableContext(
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

/**
 * Creates a `CanUseToolFn` for a background swarm worker that delegates `'ask'`
 * permission requests over `sendRequestToLeader` and fails closed to `'deny'`
 * on timeout, cancellation, or transport errors.
 */
export function createSwarmWorkerPermissionHandler(
  options: CreateSwarmWorkerPermissionHandlerOptions,
): CanUseToolFn {
  const timeoutMs = options.timeoutMs ?? DEFAULT_SWARM_PERMISSION_TIMEOUT_MS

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
    const evalContext = createSwarmDelegatableContext(typedContext)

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

    const parentSignal = typedContext.abortController.signal
    if (parentSignal.aborted) {
      const abortedDecision: PermissionDecision<Record<string, unknown>> = {
        behavior: 'deny',
        message: 'Swarm worker permission request aborted.',
        decisionReason: { type: 'asyncAgent', reason: 'aborted' },
        toolUseId,
      }
      logPermissionDecision(typedTool.name, abortedDecision)
      return abortedDecision
    }

    const effectiveInput = decision.updatedInput ?? input
    const requestId = `swarm-perm-${Date.now()}-${++swarmReqSeq}`
    const transportAbort = new AbortController()

    const transportReq: SwarmWorkerPermissionTransportRequest = {
      requestId,
      workerId: options.workerId,
      workerName: options.workerName,
      workerColor: options.workerColor,
      teamName: options.teamName,
      toolName: typedTool.name,
      toolUseId,
      description: decision.message,
      input: effectiveInput,
      suggestions: decision.suggestions,
    }

    let timeoutHandle: ReturnType<typeof setTimeout> | undefined
    const onParentAbort = (): void => {
      transportAbort.abort()
    }
    parentSignal.addEventListener('abort', onParentAbort, { once: true })

    try {
      const timeoutOutcome = new Promise<{
        kind: 'timeout'
      }>(resolve => {
        timeoutHandle = setTimeout(() => {
          transportAbort.abort()
          resolve({ kind: 'timeout' })
        }, timeoutMs)
      })

      const abortOutcome = new Promise<{
        kind: 'aborted'
      }>(resolve => {
        if (parentSignal.aborted) {
          resolve({ kind: 'aborted' })
          return
        }
        parentSignal.addEventListener(
          'abort',
          () => resolve({ kind: 'aborted' }),
          { once: true },
        )
      })

      const responseOutcome = options
        .sendRequestToLeader(transportReq, transportAbort.signal)
        .then(response => ({ kind: 'response' as const, response }))
        .catch(error => ({
          kind: 'error' as const,
          errorMessage: error instanceof Error ? error.message : String(error),
        }))

      const outcome = await Promise.race([
        responseOutcome,
        timeoutOutcome,
        abortOutcome,
      ])

      if (outcome.kind === 'timeout') {
        const timeoutDeny: PermissionDecision<Record<string, unknown>> = {
          behavior: 'deny',
          message: `Permission request to leader timed out after ${timeoutMs}ms (fail-closed).`,
          decisionReason: {
            type: 'asyncAgent',
            reason: 'leader_permission_timeout',
          },
          toolUseId,
        }
        logPermissionDecision(typedTool.name, timeoutDeny)
        return timeoutDeny
      }

      if (outcome.kind === 'aborted') {
        const abortedDeny: PermissionDecision<Record<string, unknown>> = {
          behavior: 'deny',
          message: 'Swarm worker permission request aborted.',
          decisionReason: { type: 'asyncAgent', reason: 'aborted' },
          toolUseId,
        }
        logPermissionDecision(typedTool.name, abortedDeny)
        return abortedDeny
      }

      if (outcome.kind === 'error') {
        const errorDeny: PermissionDecision<Record<string, unknown>> = {
          behavior: 'deny',
          message: `Leader permission delegation failed (fail-closed): ${outcome.errorMessage}`,
          decisionReason: {
            type: 'asyncAgent',
            reason: 'leader_transport_error',
          },
          toolUseId,
        }
        logPermissionDecision(typedTool.name, errorDeny)
        return errorDeny
      }

      const leaderResponse = outcome.response
      if (leaderResponse.approved) {
        if (leaderResponse.updatedPermissions?.length) {
          typedContext.setAppState?.(prev => ({
            ...prev,
            toolPermissionContext: applyPermissionUpdates(
              prev.toolPermissionContext,
              leaderResponse.updatedPermissions!,
            ),
          }))
        }
        const allowDecision: PermissionDecision<Record<string, unknown>> = {
          behavior: 'allow',
          updatedInput: leaderResponse.updatedInput ?? effectiveInput,
          acceptFeedback: leaderResponse.feedback,
          decisionReason: {
            type: 'asyncAgent',
            reason: 'approved_by_leader',
          },
          toolUseId,
        }
        logPermissionDecision(typedTool.name, allowDecision)
        return allowDecision
      }

      const denyDecision: PermissionDecision<Record<string, unknown>> = {
        behavior: 'deny',
        message:
          leaderResponse.feedback ??
          `Leader denied permission for ${typedTool.name}.`,
        decisionReason: {
          type: 'asyncAgent',
          reason: leaderResponse.feedback ?? 'denied_by_leader',
        },
        toolUseId,
      }
      logPermissionDecision(typedTool.name, denyDecision)
      return denyDecision
    } finally {
      if (timeoutHandle !== undefined) {
        clearTimeout(timeoutHandle)
      }
      parentSignal.removeEventListener('abort', onParentAbort)
    }
  }
}
