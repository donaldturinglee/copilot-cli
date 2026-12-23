/**
 * Interactive tool permission request handler:
 * - Enqueues `InteractivePermissionRequest` items for TUI dialog resolution
 * - Applies session/persistent `PermissionUpdate` entries upon approval
 * - Tracks consecutive and total denials in `AppState.denialTracking`
 */

import { persistPermissionUpdates } from '../../../components/permissions/permission_persistence.js'
import type {
  InteractivePermissionRequest,
  PermissionDialogResolution,
} from '../../../components/permissions/types.js'
import type { AnyTool, ToolUseContext } from '../../../tool.js'
import type {
  PermissionAskDecision,
  PermissionDecision,
} from '../../../types/permissions.js'
import {
  createDenialTrackingState,
  recordDenial,
  recordSuccess,
} from '../../../utilities/permissions/denial_tracking.js'
import { applyPermissionUpdates } from '../../../utilities/permissions/rule_matching.js'
import { applySettingsChange } from '../../../utilities/settings/apply_settings_change.js'
import { logPermissionDecision } from '../permission_logging.js'
import type { InteractivePermissionPrompter } from '../use_can_use_tool.js'

export interface InteractivePermissionHandlerParams {
  id?: string
  tool: AnyTool
  input: Record<string, unknown>
  askDecision: PermissionAskDecision<Record<string, unknown>>
  toolUseId: string
  context: ToolUseContext
  enqueueRequest: (request: InteractivePermissionRequest) => void
  onDequeueRequest?: (requestId: string) => void
  persistUpdates?: boolean
}

let interactiveSeq = 0

/**
 * Queues a single interactive permission ask request, awaits resolution (or
 * abort signal cancellation), updates `AppState.toolPermissionContext` and
 * `AppState.denialTracking`, and returns the resulting `PermissionDecision`.
 */
export async function handleInteractivePermissionRequest(
  params: InteractivePermissionHandlerParams,
): Promise<PermissionDecision<Record<string, unknown>>> {
  const {
    tool,
    input,
    askDecision,
    toolUseId,
    context,
    enqueueRequest,
    onDequeueRequest,
    persistUpdates = true,
  } = params

  const signal = context.abortController.signal
  if (signal.aborted) {
    context.setAppState?.(prev => ({
      ...prev,
      denialTracking: recordDenial(
        prev.denialTracking ?? createDenialTrackingState(),
      ),
    }))
    const abortedDecision: PermissionDecision<Record<string, unknown>> = {
      behavior: 'deny',
      message: 'Permission request aborted.',
      decisionReason: { type: 'other', reason: 'aborted' },
      toolUseId,
    }
    logPermissionDecision(tool.name, abortedDecision)
    return abortedDecision
  }

  const requestId = params.id ?? `interactive-perm-${++interactiveSeq}`
  const effectiveInput = askDecision.updatedInput ?? input

  const resolution = await new Promise<PermissionDialogResolution>(resolve => {
    let settled = false

    const finish = (res: PermissionDialogResolution): void => {
      if (settled) return
      settled = true
      signal.removeEventListener('abort', onAbort)
      onDequeueRequest?.(requestId)
      resolve(res)
    }

    const onAbort = (): void => {
      finish({
        behavior: 'deny',
        message: 'Permission request cancelled.',
      })
    }

    signal.addEventListener('abort', onAbort, { once: true })

    enqueueRequest({
      id: requestId,
      tool,
      toolName: tool.name,
      input: effectiveInput,
      askDecision,
      toolUseId,
      context,
      resolve: finish,
    })
  })

  if (resolution.behavior === 'allow') {
    if (resolution.updatedPermissions && resolution.updatedPermissions.length > 0) {
      if (resolution.persistToDisk && persistUpdates && context.setAppState) {
        persistPermissionUpdates(resolution.updatedPermissions)
        applySettingsChange('localSettings', context.setAppState)
      }
      context.setAppState?.(prev => ({
        ...prev,
        toolPermissionContext: applyPermissionUpdates(
          prev.toolPermissionContext,
          resolution.updatedPermissions!,
        ),
        denialTracking: recordSuccess(
          prev.denialTracking ?? createDenialTrackingState(),
        ),
      }))
    } else {
      context.setAppState?.(prev => ({
        ...prev,
        denialTracking: recordSuccess(
          prev.denialTracking ?? createDenialTrackingState(),
        ),
      }))
    }

    const allowDecision: PermissionDecision<Record<string, unknown>> = {
      behavior: 'allow',
      updatedInput: resolution.updatedInput ?? effectiveInput,
      decisionReason: { type: 'other', reason: 'user-approved' },
      toolUseId,
    }
    logPermissionDecision(tool.name, allowDecision)
    return allowDecision
  }

  context.setAppState?.(prev => ({
    ...prev,
    denialTracking: recordDenial(
      prev.denialTracking ?? createDenialTrackingState(),
    ),
  }))

  const denyDecision: PermissionDecision<Record<string, unknown>> = {
    behavior: 'deny',
    message: resolution.message ?? 'User rejected tool execution.',
    decisionReason: { type: 'other', reason: 'user-rejected' },
    toolUseId,
  }
  logPermissionDecision(tool.name, denyDecision)
  return denyDecision
}

/**
 * Adapts an interactive request queue callback into an `InteractivePermissionPrompter`
 * compatible with `createCanUseTool({ prompter })`, while recording denials in
 * `AppState.denialTracking`.
 */
export function createInteractivePermissionPrompter(
  enqueueRequest: (request: InteractivePermissionRequest) => void,
  options?: {
    onDequeueRequest?: (requestId: string) => void
    persistUpdates?: boolean
  },
): InteractivePermissionPrompter {
  return async ({ tool, input, askDecision, toolUseId, context }) => {
    const decision = await handleInteractivePermissionRequest({
      tool,
      input,
      askDecision,
      toolUseId,
      context,
      enqueueRequest,
      onDequeueRequest: options?.onDequeueRequest,
      persistUpdates: options?.persistUpdates,
    })

    if (decision.behavior === 'allow') {
      return {
        behavior: 'allow',
        updatedInput: decision.updatedInput,
      }
    }
    return {
      behavior: 'deny',
      message: decision.message,
    }
  }
}
