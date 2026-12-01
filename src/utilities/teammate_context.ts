/**
 * Runtime AsyncLocalStorage context for in-process teammates, enabling
 * concurrent multi-teammate execution in a single process without global
 * identity collisions.
 */

import { AsyncLocalStorage } from 'async_hooks'

export type TeammateContext = {
  /** Full deterministic agent ID, e.g. "researcher@my-team" */
  agentId: string
  /** Display name within the team, e.g. "researcher" */
  agentName: string
  /** Team name this teammate belongs to */
  teamName: string
  /** Assigned UI color */
  color?: string
  /** Whether plan mode approval is required before implementation */
  planModeRequired: boolean
  /** Leader's session ID */
  parentSessionId: string
  /** Discriminator — always true for in-process teammates */
  isInProcess: true
  /** Lifecycle AbortController */
  abortController: AbortController
}

const teammateContextStorage = new AsyncLocalStorage<TeammateContext>()

export function getTeammateContext(): TeammateContext | undefined {
  return teammateContextStorage.getStore()
}

export function runWithTeammateContext<T>(
  context: TeammateContext,
  fn: () => T,
): T {
  return teammateContextStorage.run(context, fn)
}

export function isInProcessTeammate(): boolean {
  return teammateContextStorage.getStore() !== undefined
}

export function createTeammateContext(config: {
  agentId: string
  agentName: string
  teamName: string
  color?: string
  planModeRequired?: boolean
  parentSessionId: string
  abortController?: AbortController
}): TeammateContext {
  return {
    agentId: config.agentId,
    agentName: config.agentName,
    teamName: config.teamName,
    color: config.color,
    planModeRequired: config.planModeRequired ?? false,
    parentSessionId: config.parentSessionId,
    isInProcess: true,
    abortController: config.abortController ?? new AbortController(),
  }
}
