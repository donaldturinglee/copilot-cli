import React from 'react'
import { DIAMOND_FILLED, DIAMOND_OPEN, FIGURES } from '../../constants/figures.js'
import { Text } from '../../ink/components/text.js'
import type {
  RemoteAgentTaskState,
  RemoteReviewProgress,
} from '../../tasks/types.js'
import { truncate } from '../../utilities/truncate.js'
import { ThemedText } from '../design_system/themed_text.js'

export function formatReviewStageCounts(
  reviewProgress: RemoteReviewProgress,
): string {
  const { stage, bugsFound, bugsVerified, bugsRefuted } = reviewProgress
  switch (stage) {
    case 'finding':
      return bugsFound > 0
        ? `scanning (${bugsFound} potential)`
        : 'scanning for issues'
    case 'verifying':
      return `verifying ${bugsFound} potential (${bugsVerified} confirmed${bugsRefuted ? `, ${bugsRefuted} ruled out` : ''})`
    case 'synthesizing':
      return `writing report (${bugsVerified} confirmed)`
    default:
      if (bugsVerified > 0) {
        return `${bugsVerified} ${bugsVerified === 1 ? 'issue' : 'issues'} confirmed`
      }
      if (bugsFound > 0) {
        return `${bugsFound} potential`
      }
      return 'running'
  }
}

export type RemoteSessionProgressProps = {
  task: RemoteAgentTaskState
}

export function RemoteSessionProgress({
  task,
}: RemoteSessionProgressProps): React.ReactNode {
  const title = truncate(task.title || task.description, 40)

  if (task.isRemoteReview) {
    const stageText = task.reviewProgress
      ? formatReviewStageCounts(task.reviewProgress)
      : task.status === 'completed'
        ? 'done'
        : task.status
    return (
      <Text wrap="truncate-end">
        <ThemedText color="background">{DIAMOND_FILLED}</ThemedText> {title}{' '}
        <ThemedText dimColor>({stageText})</ThemedText>
      </Text>
    )
  }

  if (task.isUltraplan) {
    const phaseLabel =
      task.status === 'running'
        ? task.ultraplanPhase === 'plan_ready'
          ? 'plan ready'
          : task.ultraplanPhase === 'needs_input'
            ? 'needs input'
            : 'planning'
        : task.status === 'completed'
          ? 'done'
          : task.status
    const icon =
      task.ultraplanPhase === 'plan_ready' ? DIAMOND_FILLED : DIAMOND_OPEN
    const color =
      task.ultraplanPhase === 'needs_input' ? 'warning' : 'background'
    return (
      <Text wrap="truncate-end">
        <ThemedText color={color}>{icon}</ThemedText> {title}{' '}
        <ThemedText color={color}>({phaseLabel})</ThemedText>
      </Text>
    )
  }

  const completedTodos = task.todoList.filter(
    t => t.status === 'completed',
  ).length
  const totalTodos = task.todoList.length
  const progressSuffix =
    totalTodos > 0 ? ` ${FIGURES.bullet} ${completedTodos}/${totalTodos}` : ''

  return (
    <Text wrap="truncate-end">
      {title} (
      <ThemedText
        color={
          task.status === 'completed'
            ? 'success'
            : task.status === 'failed'
              ? 'error'
              : 'background'
        }
      >
        {task.status === 'completed' ? 'done' : task.status}
      </ThemedText>
      {progressSuffix})
    </Text>
  )
}
