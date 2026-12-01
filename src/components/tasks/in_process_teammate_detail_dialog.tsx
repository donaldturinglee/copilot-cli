import React from 'react'
import { FIGURES } from '../../constants/figures.js'
import { useElapsedTime } from '../../hooks/use_elapsed_time.js'
import { useTerminalSize } from '../../hooks/use_terminal_size.js'
import { Box } from '../../ink/components/box.js'
import { Text } from '../../ink/components/text.js'
import type { Key, KeyboardEvent } from '../../ink/events/keyboard_event.js'
import { useInput } from '../../ink/hooks/use_input.js'
import type { InProcessTeammateTaskState } from '../../tasks/types.js'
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
import { resolveAgentColor } from './task_status_utils.js'

const MAX_RECENT_ACTIVITIES = 5

export type InProcessTeammateDetailDialogProps = {
  teammate: InProcessTeammateTaskState
  onDone: () => void
  onKill?: () => void
  onForeground?: () => void
  onBack?: () => void
  tools?: Tools
}

export function InProcessTeammateDetailDialog({
  teammate,
  onDone,
  onKill,
  onForeground,
  onBack,
  tools: externalTools,
}: InProcessTeammateDetailDialogProps): React.ReactNode {
  const [theme] = useTheme()
  const { columns } = useTerminalSize()
  const tools: Tools = externalTools ?? []

  const elapsedMs = useElapsedTime(
    teammate.startTime,
    teammate.status === 'running',
    1000,
  )
  const runtime = formatDuration(
    teammate.endTime !== undefined
      ? Math.max(0, teammate.endTime - teammate.startTime)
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
    if (input === 'f' && onForeground) {
      onForeground()
      return true
    }
    if (input === 'x' && teammate.status === 'running' && onKill) {
      onKill()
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

  const agentColor = resolveAgentColor(teammate.identity.color)
  const recentActivities =
    teammate.progress?.recentActivities?.slice(-MAX_RECENT_ACTIVITIES) ?? []
  const promptMaxChars = Math.max(60, (columns - 12) * 3)

  const statsParts = [`team: ${teammate.identity.teamName}`, runtime]
  if (
    teammate.progress?.tokenCount !== undefined &&
    teammate.progress.tokenCount > 0
  ) {
    statsParts.push(`${formatNumber(teammate.progress.tokenCount)} tokens`)
  }
  if (
    teammate.progress?.toolUseCount !== undefined &&
    teammate.progress.toolUseCount > 0
  ) {
    statsParts.push(
      `${teammate.progress.toolUseCount} ${teammate.progress.toolUseCount === 1 ? 'tool' : 'tools'}`,
    )
  }

  const renderStatus = (): React.ReactNode => {
    if (teammate.status === 'running') {
      if (teammate.awaitingPlanApproval) {
        return <ThemedText color="warning">awaiting plan approval</ThemedText>
      }
      if (teammate.isIdle) {
        return <ThemedText dimColor>idle</ThemedText>
      }
    }
    return <TaskStatusText status={teammate.status} />
  }

  return (
    <Box flexDirection="column" tabIndex={0} autoFocus onKeyDown={handleKeyDown}>
      <Dialog
        title={`@${teammate.identity.agentName}`}
        subtitle={statsParts.join(` ${FIGURES.bullet} `)}
        borderColor={agentColor ?? 'background'}
        onCancel={onDone}
        width={Math.min(Math.max(48, columns - 4), 100)}
        footer={
          <Byline>
            {onBack ? (
              <KeyboardShortcutHint shortcut="←" action="go back" />
            ) : null}
            <KeyboardShortcutHint shortcut="Esc/Enter/Space" action="close" />
            {onForeground ? (
              <KeyboardShortcutHint shortcut="f" action="view transcript" />
            ) : null}
            {teammate.status === 'running' && onKill ? (
              <KeyboardShortcutHint shortcut="x" action="stop" />
            ) : null}
          </Byline>
        }
      >
        <Box flexDirection="column" gap={1}>
          <Box flexDirection="row" gap={1}>
            <ThemedText bold color={agentColor}>
              @{teammate.identity.agentName}
            </ThemedText>
            {renderStatus()}
            {teammate.status === 'failed' && teammate.error ? (
              <ThemedText color="error">({teammate.error})</ThemedText>
            ) : null}
          </Box>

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
              <Text wrap="wrap">{truncate(teammate.prompt, promptMaxChars)}</Text>
            </ThemedBox>
          </Box>
        </Box>
      </Dialog>
    </Box>
  )
}
