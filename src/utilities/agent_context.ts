/**
 * AsyncLocalStorage-backed execution context for in-process subagents and teammates.
 *
 * Isolates concurrent background subagent execution chains without mutating
 * shared global state.
 */

import { AsyncLocalStorage } from 'async_hooks'
import type { VerifiedNonSensitiveAnalyticsMetadata } from '../services/analytics/index.js'

/**
 * Execution context for subagents launched by the Agent tool.
 */
export interface SubagentContext {
  agentId: string
  parentSessionId?: string
  agentType: 'subagent'
  subagentName?: string
  isBuiltIn?: boolean
  invokingRequestId?: string
  invocationKind?: 'spawn' | 'resume'
  invocationEmitted?: boolean
}

/**
 * Execution context for in-process swarm teammates.
 */
export interface TeammateAgentContext {
  agentId: string
  agentName: string
  teamName: string
  agentColor?: string
  planModeRequired: boolean
  parentSessionId: string
  isTeamLead: boolean
  agentType: 'teammate'
  invokingRequestId?: string
  invocationKind?: 'spawn' | 'resume'
  invocationEmitted?: boolean
}

export type AgentContext = SubagentContext | TeammateAgentContext

const agentContextStorage = new AsyncLocalStorage<AgentContext>()

/**
 * Returns the active `AgentContext` for the current async execution chain,
 * or `undefined` when executing on the main REPL thread.
 */
export function getCurrentAgentContext(): AgentContext | undefined {
  return agentContextStorage.getStore()
}

/**
 * Alias for `getCurrentAgentContext()` for cross-module compatibility.
 */
export function getAgentContext(): AgentContext | undefined {
  return agentContextStorage.getStore()
}

/**
 * Runs `fn` within the given `AgentContext`, propagating across all async
 * operations spawned inside `fn`.
 */
export function runWithAgentContext<T>(context: AgentContext, fn: () => T): T {
  return agentContextStorage.run(context, fn)
}

/**
 * Type guard checking whether `context` is a `SubagentContext`.
 */
export function isSubagentContext(
  context: AgentContext | undefined = getCurrentAgentContext(),
): context is SubagentContext {
  return context?.agentType === 'subagent'
}

/**
 * Type guard checking whether `context` is a `TeammateAgentContext`.
 */
export function isTeammateAgentContext(
  context: AgentContext | undefined = getCurrentAgentContext(),
): context is TeammateAgentContext {
  return context?.agentType === 'teammate'
}

/**
 * Returns true if the current async context is an in-process swarm teammate.
 */
export function isInProcessTeammate(): boolean {
  return isTeammateAgentContext(getCurrentAgentContext())
}

/**
 * Returns an analytics-safe subagent name (`subagentName` for built-ins,
 * `'user-defined'` for custom agents, or `undefined` outside a subagent).
 */
export function getSubagentLogName():
  | VerifiedNonSensitiveAnalyticsMetadata
  | undefined {
  const context = getCurrentAgentContext()
  if (!isSubagentContext(context) || !context.subagentName) {
    return undefined
  }
  return (
    context.isBuiltIn ? context.subagentName : 'user-defined'
  ) as VerifiedNonSensitiveAnalyticsMetadata
}

/**
 * Consumes `invokingRequestId` at most once per spawn/resume boundary so
 * downstream telemetry records a single causal edge per invocation.
 */
export function consumeInvokingRequestId():
  | {
      invokingRequestId: string
      invocationKind: 'spawn' | 'resume' | undefined
    }
  | undefined {
  const context = getCurrentAgentContext()
  if (!context?.invokingRequestId || context.invocationEmitted) {
    return undefined
  }
  context.invocationEmitted = true
  return {
    invokingRequestId: context.invokingRequestId,
    invocationKind: context.invocationKind,
  }
}
