import { FIGURES, PLAY_ICON } from '../../constants/figures.js'
import { isTerminalTaskStatus, type TaskStatus } from '../../task.js'
import {
  type InProcessTeammateTaskState,
  isInProcessTeammateTask,
  type TaskState,
  type ToolActivity,
} from '../../tasks/types.js'
import type { Theme } from '../../utilities/theme.js'
import { truncate } from '../../utilities/truncate.js'

export const AGENT_COLOR_TO_THEME_COLOR: Record<string, keyof Theme> = {
  red: 'red_FOR_SUBAGENTS_ONLY',
  blue: 'blue_FOR_SUBAGENTS_ONLY',
  green: 'green_FOR_SUBAGENTS_ONLY',
  yellow: 'yellow_FOR_SUBAGENTS_ONLY',
  purple: 'purple_FOR_SUBAGENTS_ONLY',
  orange: 'orange_FOR_SUBAGENTS_ONLY',
  pink: 'pink_FOR_SUBAGENTS_ONLY',
  cyan: 'cyan_FOR_SUBAGENTS_ONLY',
}

export function resolveAgentColor(color?: string): keyof Theme | undefined {
  if (!color) {
    return undefined
  }
  return AGENT_COLOR_TO_THEME_COLOR[color]
}

export function isTerminalStatus(status: TaskStatus): boolean {
  return isTerminalTaskStatus(status)
}

export function getTaskStatusIcon(
  status: TaskStatus,
  task?: Partial<InProcessTeammateTaskState> & { shutdownRequested?: boolean },
): string {
  if (task?.shutdownRequested) return FIGURES.warning
  if (task?.awaitingPlanApproval) return '?'
  if (task?.isIdle && status === 'running') return FIGURES.ellipsis
  switch (status) {
    case 'completed':
      return FIGURES.tick
    case 'failed':
    case 'killed':
      return FIGURES.cross
    default:
      return PLAY_ICON
  }
}

export function getTaskStatusColor(
  status: TaskStatus,
  task?: Partial<InProcessTeammateTaskState> & { shutdownRequested?: boolean },
): keyof Theme {
  if (task?.shutdownRequested || task?.awaitingPlanApproval) return 'warning'
  if (task?.isIdle && status === 'running') return 'inactive'
  switch (status) {
    case 'completed':
      return 'success'
    case 'failed':
      return 'error'
    case 'killed':
      return 'warning'
    default:
      return 'background'
  }
}

/**
 * Summarizes recent tool activities into a concise human-readable status phrase.
 */
export function summarizeRecentActivities(
  activities: readonly ToolActivity[],
): string | null {
  if (activities.length === 0) {
    return null
  }
  const latest = activities[activities.length - 1]
  if (!latest) {
    return null
  }
  if (latest.activityDescription) {
    return latest.activityDescription
  }

  let sameToolRun = 0
  for (let i = activities.length - 1; i >= 0; i--) {
    if (activities[i]?.toolName === latest.toolName) {
      sameToolRun++
    } else {
      break
    }
  }

  const label = latest.toolName
  return sameToolRun > 1 ? `Running ${label} (${sameToolRun}x)` : `Running ${label}`
}

/**
 * Human-readable description of what an in-process teammate is doing right now.
 */
export function describeTeammateActivity(
  teammate: InProcessTeammateTaskState,
): string {
  if (teammate.awaitingPlanApproval) {
    return 'awaiting plan approval'
  }
  if (teammate.isIdle) {
    return 'idle'
  }
  const activityDesc = teammate.progress?.lastActivity?.activityDescription
  if (activityDesc) {
    return truncate(activityDesc, 40)
  }
  if (teammate.progress?.recentActivities) {
    const summary = summarizeRecentActivities(
      teammate.progress.recentActivities,
    )
    if (summary) {
      return truncate(summary, 40)
    }
  }
  return 'working'
}

/**
 * Returns running in-process teammates sorted alphabetically by `agentName`.
 */
export function getRunningTeammatesSorted(
  tasks: Record<string, TaskState>,
): InProcessTeammateTaskState[] {
  return Object.values(tasks)
    .filter(
      (t): t is InProcessTeammateTaskState =>
        isInProcessTeammateTask(t) && t.status === 'running',
    )
    .sort((a, b) => a.identity.agentName.localeCompare(b.identity.agentName))
}

/**
 * Returns true if the background-tasks footer pill should be hidden.
 */
export function shouldHideTasksFooter(
  tasks: Record<string, TaskState>,
  options?: { isRemoteMode?: boolean; showSpinnerTree?: boolean },
): boolean {
  if (options?.isRemoteMode) {
    return true
  }
  const visibleTasks = Object.values(tasks).filter(t => {
    if (t.status !== 'running' && t.status !== 'pending') {
      return false
    }
    if ('isBackgrounded' in t && t.isBackgrounded === false) {
      return false
    }
    return true
  })
  if (visibleTasks.length === 0) {
    return true
  }
  if (
    options?.showSpinnerTree &&
    visibleTasks.every(t => isInProcessTeammateTask(t))
  ) {
    return true
  }
  return false
}
