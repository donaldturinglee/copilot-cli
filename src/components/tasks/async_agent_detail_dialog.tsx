import React from 'react'
import { FIGURES } from '../../constants/figures.js'
import { useElapsedTime } from '../../hooks/use_elapsed_time.js'
import { useTerminalSize } from '../../hooks/use_terminal_size.js'
import { Box } from '../../ink/components/box.js'
import { Text } from '../../ink/components/text.js'
import type { Key, KeyboardEvent } from '../../ink/events/keyboard_event.js'
import { useInput } from '../../ink/hooks/use_input.js'
import type { LocalAgentTaskState } from '../../tasks/types.js'
import type { Tools } from '../../tool.js'
import { formatDuration, formatNumber } from '../../utilities/format.js'
import { truncate } from '../../utilities/truncate.js'
import { Byline } from '../design_system/byline.js'
import { Dialog } from '../design_system/dialog.js'
import { KeyboardShortcutHint } from '../design_system/keyboard_shortcut_hint.js'
import { useTheme } from '../design_system/theme_provider.js'
import { ThemedBox } from '../design_system/themed_box.js'
import { ThemedText } from '../design_system/themed_text.js'
import { renderToolActivity } from './render_tool_activity.js'
import { TaskStatusText } from './shell_progress.js'

const MAX_RECENT_ACTIVITIES = 5

export type AsyncAgentDetailDialogProps = {
  agent: LocalAgentTaskState
  onDone: () => void
  onKillAgent?: () => void
  onBack?: () => void
  tools?: Tools
}

export function AsyncAgentDetailDialog({
  agent,
  onDone,
  onKillAgent,
  onBack,
  tools: externalTools,
}: AsyncAgentDetailDialogProps): React.ReactNode {
  const [theme] = useTheme()
  const { columns } = useTerminalSize()
  const tools: Tools = externalTools ?? []

  const elapsedMs = useElapsedTime(
    agent.startTime,
    agent.status === 'running',
    1000,
  )
  const runtime = formatDuration(
    agent.endTime !== undefined
      ? Math.max(0, agent.endTime - agent.startTime)
      : elapsedMs,
  )

  const dispatchAction = (input: string, key: Key): boolean => {
    if (key.escape || key.return || input === ' ') {
      onDone()
      return true
    }
    if (key.leftArrow && onBack) {
      onBack()
      return true
    }
    if (input === 'x' && agent.status === 'running' && onKillAgent) {
      onKillAgent()
      return true
    }
    return false
  }

  useInput((input, key) => {
    dispatchAction(input, key)
  })

  const handleKeyDown = (e: KeyboardEvent): void => {
    if (dispatchAction(e.input, e.key)) {
      e.preventDefault()
    }
  }

  const recentActivities =
    agent.progress?.recentActivities?.slice(-MAX_RECENT_ACTIVITIES) ?? []
  const promptMaxChars = Math.max(60, (columns - 12) * 3)
  const agentTypeLabel = agent.selectedAgent?.agentType ?? agent.agentType
  const title = `${agentTypeLabel} › ${agent.description || 'Async agent'}`

  const statsParts = [runtime]
  if (agent.progress?.tokenCount !== undefined && agent.progress.tokenCount > 0) {
    statsParts.push(`${formatNumber(agent.progress.tokenCount)} tokens`)
  }
  if (
    agent.progress?.toolUseCount !== undefined &&
    agent.progress.toolUseCount > 0
  ) {
    statsParts.push(
      `${agent.progress.toolUseCount} ${agent.progress.toolUseCount === 1 ? 'tool' : 'tools'}`,
    )
  }

  return (
    <Box flexDirection="column" tabIndex={0} autoFocus onKeyDown={handleKeyDown}>
      <Dialog
        title={title}
        subtitle={statsParts.join(` ${FIGURES.bullet} `)}
        borderColor="background"
        onCancel={onDone}
        width={Math.min(Math.max(48, columns - 4), 100)}
        footer={
          <Byline>
            {onBack ? (
              <KeyboardShortcutHint shortcut="←" action="go back" />
            ) : null}
            <KeyboardShortcutHint shortcut="Esc/Enter/Space" action="close" />
            {agent.status === 'running' && onKillAgent ? (
              <KeyboardShortcutHint shortcut="x" action="stop" />
            ) : null}
          </Byline>
        }
      >
        <Box flexDirection="column" gap={1}>
          <Box flexDirection="row" gap={1}>
            <TaskStatusText status={agent.status} />
            {agent.status === 'failed' && agent.error ? (
              <ThemedText color="error">({agent.error})</ThemedText>
            ) : null}
          </Box>

          {agent.worktreePath ? (
            <Text>
              <Text bold>Worktree:</Text> {agent.worktreePath}
              {agent.worktreeBranch ? ` (${agent.worktreeBranch})` : ''}
            </Text>
          ) : null}

          {recentActivities.length > 0 ? (
            <Box flexDirection="column">
              <Text bold>Progress</Text>
              {recentActivities.map((activity, index) => (
                <Box key={index}>
                  {renderToolActivity(activity, tools, theme)}
                </Box>
              ))}
            </Box>
          ) : null}

          <Box flexDirection="column">
            <Text bold>Prompt</Text>
            <ThemedBox borderStyle="round" borderDimColor paddingX={1}>
              <Text wrap="wrap">{truncate(agent.prompt, promptMaxChars)}</Text>
            </ThemedBox>
          </Box>
        </Box>
      </Dialog>
    </Box>
  )
}
