import React from 'react'
import { ThemedText } from '../design_system/themed_text.js'
import type { TaskStatus } from '../../task.js'
import type {
  LocalShellTaskState,
  MonitorMcpTaskState,
} from '../../tasks/types.js'
import { truncate } from '../../utilities/truncate.js'

export type TaskStatusTextProps = {
  status: TaskStatus
}

export function TaskStatusText({ status }: TaskStatusTextProps): React.ReactNode {
  switch (status) {
    case 'running':
    case 'pending':
      return <ThemedText color="background">{status}</ThemedText>
    case 'completed':
      return <ThemedText color="success">done</ThemedText>
    case 'failed':
      return <ThemedText color="error">error</ThemedText>
    case 'killed':
      return <ThemedText color="warning">stopped</ThemedText>
  }
}

export type ShellProgressProps = {
  task: LocalShellTaskState | MonitorMcpTaskState
}

export function ShellProgress({ task }: ShellProgressProps): React.ReactNode {
  const isMonitor =
    task.type === 'monitor_mcp' ||
    (task.type === 'local_bash' && task.kind === 'monitor')
  const rawLabel = task.description ?? task.command
  const label = isMonitor ? rawLabel : truncate(rawLabel, 40)

  return (
    <ThemedText wrap="truncate-end">
      {label} (<TaskStatusText status={task.status} />)
    </ThemedText>
  )
}
