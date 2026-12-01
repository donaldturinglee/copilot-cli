/**
 * Pure state types and type guards for `LocalShellTask` (`local_bash`),
 * kept free of React/Ink imports so headless callers can inspect shell tasks.
 */

import type { TaskStateBase } from '../../task.js'
import type { AgentId } from '../../types/ids.js'
import type { TaskOutput } from '../../utilities/task/task_output.js'

export type BashTaskKind = 'bash' | 'monitor'

export interface LocalShellExecResult {
  code: number
  stdout: string
  stderr: string
  interrupted: boolean
}

export interface LocalShellCommandHandle {
  readonly taskOutput: TaskOutput
  readonly status?: 'running' | 'backgrounded' | 'completed' | 'killed'
  readonly pid?: number
  readonly result: Promise<LocalShellExecResult>
  background(taskId: string): boolean
  kill(): void
  cleanup(): void
}

type TaskStateFields = {
  [K in keyof TaskStateBase]: TaskStateBase[K]
}

export type LocalShellTaskState = TaskStateFields & {
  type: 'local_bash'
  command: string
  result?: {
    code: number
    interrupted: boolean
  }
  completionStatusSentInAttachment: boolean
  shellCommand: LocalShellCommandHandle | null
  unregisterCleanup?: () => void
  cleanupTimeoutId?: ReturnType<typeof setTimeout>
  lastReportedTotalLines: number
  isBackgrounded: boolean
  agentId?: AgentId
  kind?: BashTaskKind
  abortController?: AbortController
}

export function isLocalShellTask(task: unknown): task is LocalShellTaskState {
  return (
    typeof task === 'object' &&
    task !== null &&
    'type' in task &&
    task.type === 'local_bash'
  )
}
