/**
 * Core background task contract, high-entropy prefixed `TaskId` generator,
 * and shared `TaskStateBase` initializer.
 */

import { randomBytes } from 'crypto'
import type { AppState } from './state/app_state_store.js'
import {
  isTerminalTaskStatus,
  type TaskStatus,
  type TaskType,
} from './types/forward.js'
import type { AgentId } from './types/ids.js'
import { getTaskOutputPath } from './utilities/task/disk_output.js'

export { isTerminalTaskStatus, type TaskStatus, type TaskType }

export interface TaskHandle {
  taskId: string
  cleanup?: () => void
}

export type SetAppState = (updater: (prev: AppState) => AppState) => void

export interface TaskContext {
  abortController: AbortController
  getAppState: () => AppState
  setAppState: SetAppState
}

export interface TaskStateBase {
  id: string
  type: TaskType
  status: TaskStatus
  description: string
  toolUseId?: string
  startTime: number
  endTime?: number
  totalPausedMs?: number
  outputFile: string
  outputOffset: number
  notified: boolean
}

export interface LocalShellSpawnInput {
  command: string
  description: string
  timeout?: number
  toolUseId?: string
  agentId?: AgentId
  kind?: 'bash' | 'monitor'
}

export interface Task {
  name: string
  type: TaskType
  kill(taskId: string, setAppState: SetAppState): Promise<void>
}

const TASK_ID_PREFIXES: Record<TaskType, string> = {
  local_bash: 'b',
  local_agent: 'a',
  remote_agent: 'r',
  in_process_teammate: 't',
  local_workflow: 'w',
  monitor_mcp: 'm',
  dream: 'd',
}

// Case-insensitive-safe alphabet (digits + lowercase, 36^8 ~= 2.8e12 combinations)
// resisting symlink prediction attacks in temp directories.
const TASK_ID_ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz'

/**
 * Generates a prefixed high-entropy 9-character task ID (`<prefix><8 base36 chars>`).
 */
export function generateTaskId(type: TaskType): string {
  const prefix = TASK_ID_PREFIXES[type] ?? 'x'
  const bytes = randomBytes(8)
  let id = prefix
  for (let i = 0; i < 8; i++) {
    id += TASK_ID_ALPHABET[bytes[i]! % TASK_ID_ALPHABET.length]
  }
  return id
}

/**
 * Validates whether a string matches the canonical generated task ID format.
 */
export function isValidTaskId(value: string): boolean {
  return /^[bartwmdx][0-9a-z]{8}$/.test(value)
}

/**
 * Creates the base state shared across all concrete `TaskState` variants.
 */
export function createTaskStateBase(
  id: string,
  type: TaskType,
  description: string,
  toolUseId?: string,
): TaskStateBase {
  return {
    id,
    type,
    status: 'pending',
    description,
    toolUseId,
    startTime: Date.now(),
    outputFile: getTaskOutputPath(id),
    outputOffset: 0,
    notified: false,
  }
}
