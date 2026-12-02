/**
 * Central `Task` handler registry (`getAllTasks`, `getTaskByType`,
 * `registerTaskHandler`). Pre-registers `LocalShellTask`, `LocalAgentTask`,
 * `InProcessTeammateTask`, and `DreamTask`, and allows downstream remote/workflow
 * task modules to register their killers without circular imports.
 */

import type { Task, TaskType } from './task.js'
import { DreamTask } from './tasks/dream_task/dream_task.js'
import { InProcessTeammateTask } from './tasks/in_process_teammate_task/in_process_teammate_task.js'
import { LocalAgentTask } from './tasks/local_agent_task/local_agent_task.js'
import { LocalShellTask } from './tasks/local_shell_task/local_shell_task.js'
import { RemoteAgentTask } from './tasks/remote_agent_task/remote_agent_task.js'

const taskHandlers = new Map<TaskType, Task>([
  [LocalShellTask.type, LocalShellTask],
  [LocalAgentTask.type, LocalAgentTask],
  [InProcessTeammateTask.type, InProcessTeammateTask],
  [DreamTask.type, DreamTask],
  [RemoteAgentTask.type, RemoteAgentTask],
])

/**
 * Registers (or replaces) the `Task` lifecycle handler for `task.type`.
 */
export function registerTaskHandler(task: Task): void {
  taskHandlers.set(task.type, task)
}

/**
 * Returns all currently registered `Task` handlers.
 */
export function getAllTasks(): Task[] {
  return Array.from(taskHandlers.values())
}

/**
 * Looks up a `Task` handler by `type`.
 */
export function getTaskByType(type: TaskType): Task | undefined {
  return taskHandlers.get(type)
}
