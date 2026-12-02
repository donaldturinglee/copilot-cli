import { sleep } from '../sleep.js'
import type { CodeSessionEvent } from '../teleport/types.js'
import {
  buildUltraplanPrompt,
  findUltraplanKeywordPositions,
  hasUltraplanKeyword,
  replaceUltraplanKeyword,
  ULTRAPLAN_KEYWORD,
  ULTRAPLAN_TELEPORT_SENTINEL,
  ULTRAPLAN_TIMEOUT_MS,
} from './prompt.js'

export {
  buildUltraplanPrompt,
  findUltraplanKeywordPositions,
  hasUltraplanKeyword,
  replaceUltraplanKeyword,
  ULTRAPLAN_KEYWORD,
  ULTRAPLAN_TELEPORT_SENTINEL,
  ULTRAPLAN_TIMEOUT_MS,
}

export type UltraplanPhase = 'running' | 'needs_input' | 'plan_ready'

export type ExitPlanModeScannerState =
  | 'scanning'
  | 'approved'
  | 'rejected'
  | 'teleport_local'
  | 'terminated'

export type UltraplanStopReason =
  | 'completed'
  | 'errored'
  | 'interrupted'
  | 'quiet_timeout'
  | 'max_lifetime'

export type ScanResult =
  | { kind: 'approved'; plan: string }
  | { kind: 'teleport_local'; plan: string }
  | { kind: 'terminated'; subtype: string }
  | { kind: 'pending'; phase: UltraplanPhase }

export class UltraplanPollError extends Error {
  readonly detail: string
  readonly reason: UltraplanStopReason | 'no_plan' | 'rejected_local'

  constructor(
    detail: string,
    reason: UltraplanStopReason | 'no_plan' | 'rejected_local',
  ) {
    super(detail)
    this.name = 'UltraplanPollError'
    this.detail = detail
    this.reason = reason
  }
}

type RawBlock = {
  type?: string
  id?: string
  name?: string
  input?: Record<string, unknown>
  tool_use_id?: string
  is_error?: boolean
  content?: unknown
  text?: string
}

function extractBlocks(content: unknown): RawBlock[] {
  if (!Array.isArray(content)) return []
  return content.filter(
    (item): item is RawBlock => typeof item === 'object' && item !== null,
  )
}

function extractTextFromToolResultContent(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map(block => {
        if (
          typeof block === 'object' &&
          block !== null &&
          'text' in block &&
          typeof (block as { text?: unknown }).text === 'string'
        ) {
          return (block as { text: string }).text
        }
        return ''
      })
      .join('\n')
  }
  return ''
}

function readEventPayload(ev: CodeSessionEvent): {
  uuid?: string
  type: string
  subtype?: string
  role?: string
  content?: unknown
} {
  const inner = ev.data
  if (inner && typeof inner === 'object') {
    const innerMsg = inner.message as
      | { role?: string; content?: unknown }
      | undefined
    return {
      uuid:
        typeof inner.uuid === 'string'
          ? inner.uuid
          : typeof ev.uuid === 'string'
            ? ev.uuid
            : undefined,
      type: typeof inner.type === 'string' ? inner.type : ev.type,
      subtype:
        typeof inner.subtype === 'string' ? inner.subtype : ev.subtype,
      role: innerMsg?.role ?? ev.message?.role,
      content: innerMsg?.content ?? ev.message?.content,
    }
  }
  return {
    uuid: ev.uuid,
    type: ev.type,
    subtype: ev.subtype,
    role: ev.message?.role,
    content: ev.message?.content,
  }
}

/**
 * Stateful event-stream scanner tracking `ExitPlanMode` tool calls, user
 * approvals/rejections, local teleport sentinel responses, and session results.
 *
 * State transitions:
 * - `'scanning'` -> `'approved'` (non-error `tool_result` matching `ExitPlanMode`)
 * - `'scanning'` -> `'rejected'` (`is_error: true` `tool_result` without teleport sentinel;
 *   recovers back to `'scanning'` when the assistant emits a subsequent `ExitPlanMode`
 *   or continues working, until a terminal result arrives)
 * - `'scanning'` -> `'teleport_local'` (`is_error: true` containing `ULTRAPLAN_TELEPORT_SENTINEL`)
 * - `'scanning'` | `'rejected'` -> `'terminated'` (`result` event reached without approval)
 */
export class ExitPlanModeScanner {
  private currentState: ExitPlanModeScannerState = 'scanning'
  private seenUuids = new Set<string>()
  private pendingExitCalls = new Map<string, string>()
  private pendingOtherInteractionIds = new Set<string>()
  private approvedPlanText: string | null = null
  private teleportPlanText: string | null = null
  private terminatedSubtypeValue: string | null = null
  private rejectCountValue = 0

  get state(): ExitPlanModeScannerState {
    return this.currentState
  }

  get rejectCount(): number {
    return this.rejectCountValue
  }

  get rescanAfterRejection(): boolean {
    return this.rejectCountValue > 0 && this.pendingExitCalls.size === 0
  }

  get approvedPlan(): string | null {
    return this.approvedPlanText
  }

  get teleportPlan(): string | null {
    return this.teleportPlanText
  }

  get phase(): UltraplanPhase {
    if (this.currentState === 'approved' || this.currentState === 'teleport_local') {
      return 'plan_ready'
    }
    if (this.pendingExitCalls.size > 0) {
      return 'plan_ready'
    }
    if (this.pendingOtherInteractionIds.size > 0) {
      return 'needs_input'
    }
    return 'running'
  }

  ingest(events: readonly CodeSessionEvent[]): ScanResult {
    for (const rawEvent of events) {
      const ev = readEventPayload(rawEvent)
      if (ev.uuid) {
        if (this.seenUuids.has(ev.uuid)) continue
        this.seenUuids.add(ev.uuid)
      }

      if (this.currentState === 'approved' && this.approvedPlanText !== null) {
        return { kind: 'approved', plan: this.approvedPlanText }
      }
      if (
        this.currentState === 'teleport_local' &&
        this.teleportPlanText !== null
      ) {
        return { kind: 'teleport_local', plan: this.teleportPlanText }
      }
      if (this.currentState === 'terminated') {
        return {
          kind: 'terminated',
          subtype: this.terminatedSubtypeValue ?? 'unknown',
        }
      }

      if (ev.type === 'assistant' || ev.role === 'assistant') {
        for (const block of extractBlocks(ev.content)) {
          if (block.type === 'tool_use' && block.id && block.name) {
            if (block.name === 'ExitPlanMode') {
              const rawPlan = block.input?.plan
              const plan =
                typeof rawPlan === 'string' && rawPlan.trim().length > 0
                  ? rawPlan
                  : ''
              this.pendingExitCalls.set(block.id, plan)
              if (this.currentState === 'rejected') {
                this.currentState = 'scanning'
              }
            } else if (block.name === 'AskUserQuestion') {
              this.pendingOtherInteractionIds.add(block.id)
            }
          }
        }
      } else if (ev.type === 'user' || ev.role === 'user') {
        for (const block of extractBlocks(ev.content)) {
          if (block.type === 'tool_result' && block.tool_use_id) {
            this.pendingOtherInteractionIds.delete(block.tool_use_id)
            const candidatePlan = this.pendingExitCalls.get(block.tool_use_id)
            if (candidatePlan !== undefined) {
              this.pendingExitCalls.delete(block.tool_use_id)
              const resultText = extractTextFromToolResultContent(block.content)
              if (block.is_error) {
                if (resultText.includes(ULTRAPLAN_TELEPORT_SENTINEL)) {
                  this.currentState = 'teleport_local'
                  this.teleportPlanText = candidatePlan
                  return { kind: 'teleport_local', plan: candidatePlan }
                }
                this.rejectCountValue += 1
                this.currentState = 'rejected'
              } else {
                const resolvedPlan = candidatePlan || resultText
                this.currentState = 'approved'
                this.approvedPlanText = resolvedPlan
                return { kind: 'approved', plan: resolvedPlan }
              }
            }
          }
        }
      } else if (ev.type === 'result') {
        const subtype = ev.subtype ?? 'completed'
        this.currentState = 'terminated'
        this.terminatedSubtypeValue = subtype
        return { kind: 'terminated', subtype }
      }
    }

    if (this.currentState === 'approved' && this.approvedPlanText !== null) {
      return { kind: 'approved', plan: this.approvedPlanText }
    }
    if (
      this.currentState === 'teleport_local' &&
      this.teleportPlanText !== null
    ) {
      return { kind: 'teleport_local', plan: this.teleportPlanText }
    }
    if (this.currentState === 'terminated') {
      return {
        kind: 'terminated',
        subtype: this.terminatedSubtypeValue ?? 'unknown',
      }
    }

    return { kind: 'pending', phase: this.phase }
  }
}

export function extractApprovedPlan(
  events: readonly CodeSessionEvent[],
): ScanResult {
  const scanner = new ExitPlanModeScanner()
  return scanner.ingest(events)
}

export async function pollForApprovedExitPlanMode(
  sessionId: string,
  fetchEvents: (
    sessionId: string,
    afterId: string | null,
  ) => Promise<{
    events: CodeSessionEvent[]
    lastId: string | null
    sessionStatus?: string
  }>,
  timeoutMs: number = ULTRAPLAN_TIMEOUT_MS,
  onPhaseChange?: (phase: UltraplanPhase) => void,
  stopSignal?: { stopped: boolean },
  pollIntervalMs = 3000,
): Promise<{ plan: string; ExecutionTarget: 'remote' | 'local' }> {
  const scanner = new ExitPlanModeScanner()
  let afterId: string | null = null
  let lastPhase: UltraplanPhase | null = null
  const deadline = Date.now() + timeoutMs

  while (!stopSignal?.stopped) {
    if (Date.now() > deadline) {
      throw new UltraplanPollError(
        'Ultraplan session timed out before plan approval',
        'max_lifetime',
      )
    }

    const batch = await fetchEvents(sessionId, afterId)
    if (batch.lastId) {
      afterId = batch.lastId
    }

    const result = scanner.ingest(batch.events)
    if (result.kind === 'approved') {
      return { plan: result.plan, ExecutionTarget: 'remote' }
    }
    if (result.kind === 'teleport_local') {
      return { plan: result.plan, ExecutionTarget: 'local' }
    }
    if (result.kind === 'terminated') {
      const reason: UltraplanStopReason =
        result.subtype === 'success' || result.subtype === 'completed'
          ? 'completed'
          : result.subtype === 'interrupted'
            ? 'interrupted'
            : 'errored'
      throw new UltraplanPollError(
        `Remote session ended (${result.subtype}) without an approved plan`,
        reason,
      )
    }

    if (result.phase !== lastPhase) {
      lastPhase = result.phase
      onPhaseChange?.(result.phase)
    }

    if (
      batch.sessionStatus === 'archived' ||
      batch.sessionStatus === 'failed'
    ) {
      throw new UltraplanPollError(
        `Remote session became ${batch.sessionStatus}`,
        'errored',
      )
    }

    await sleep(pollIntervalMs)
  }

  throw new UltraplanPollError('Ultraplan polling cancelled', 'interrupted')
}
