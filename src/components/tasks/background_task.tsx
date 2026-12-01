import React from 'react'
import { FIGURES } from '../../constants/figures.js'
import { Text } from '../../ink/components/text.js'
import type { TaskState } from '../../tasks/types.js'
import { truncate } from '../../utilities/truncate.js'
import { ThemedText } from '../design_system/themed_text.js'
import { RemoteSessionProgress } from './remote_session_progress.js'
import { ShellProgress, TaskStatusText } from './shell_progress.js'
import {
  describeTeammateActivity,
  resolveAgentColor,
} from './task_status_utils.js'

export type BackgroundTaskProps = {
  task: TaskState
}

/**
 * Renders a concise single-line summary row for any `TaskState` variant.
 */
export function BackgroundTask({ task }: BackgroundTaskProps): React.ReactNode {
  switch (task.type) {
    case 'local_bash':
    case 'monitor_mcp':
      return <ShellProgress task={task} />

    case 'remote_agent':
      return <RemoteSessionProgress task={task} />

    case 'local_agent': {
      const label = truncate(task.description || task.prompt, 40)
      const agentType = task.selectedAgent?.agentType ?? task.agentType
      return (
        <Text wrap="truncate-end">
          <ThemedText bold>{agentType}</ThemedText> › {label} (
          <TaskStatusText status={task.status} />)
        </Text>
      )
    }

    case 'in_process_teammate': {
      const color = resolveAgentColor(task.identity.color)
      const activity =
        task.status === 'running'
          ? describeTeammateActivity(task)
          : task.status === 'killed'
            ? 'stopped'
            : task.status
      return (
        <Text wrap="truncate-end">
          <ThemedText bold color={color}>
            @{task.identity.agentName}
          </ThemedText>{' '}
          <ThemedText dimColor>({activity})</ThemedText>
        </Text>
      )
    }

    case 'local_workflow': {
      const label = truncate(task.workflowName ?? task.description, 40)
      const agentSuffix =
        task.agentCount !== undefined && task.agentCount > 0
          ? ` ${FIGURES.bullet} ${task.agentCount} ${task.agentCount === 1 ? 'agent' : 'agents'}`
          : ''
      return (
        <Text wrap="truncate-end">
          {label} (<TaskStatusText status={task.status} />
          {agentSuffix})
        </Text>
      )
    }

    case 'dream': {
      const phaseLabel =
        task.status === 'running'
          ? task.phase === 'updating'
            ? 'updating memory'
            : 'consolidating memory'
          : task.status === 'killed'
            ? 'stopped'
            : task.status
      return (
        <Text wrap="truncate-end">
          Dreaming <ThemedText dimColor>({phaseLabel})</ThemedText>
        </Text>
      )
    }
  }
}
