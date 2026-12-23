import React from 'react'
import { Box } from '../../ink/components/box.js'
import { Text } from '../../ink/components/text.js'
import type { ColorValue } from '../../ink/styles.js'
import {
  classifyComputerUseRisk,
  type ComputerUseAction,
  type ComputerUseActionKind,
  type ComputerUseActionResult,
  type ComputerUseRiskLevel,
  describeComputerUseAction,
} from './types.js'

export type ComputerUseActionBadgeProps = {
  action: ComputerUseAction | ComputerUseActionKind
  showRisk?: boolean
}

function riskColor(risk: ComputerUseRiskLevel): ColorValue {
  if (risk === 'high') return 'red'
  if (risk === 'medium') return 'yellow'
  return 'green'
}

export function ComputerUseActionBadge({
  action,
  showRisk = true,
}: ComputerUseActionBadgeProps): React.ReactNode {
  const risk = classifyComputerUseRisk(action)
  const desc = typeof action === 'string' ? null : describeComputerUseAction(action)
  const label: string = typeof action === 'string' ? action : (desc?.label ?? action.action)

  return (
    <Box flexDirection="row" gap={1}>
      <Text color="cyan" bold>
        [Computer Use: {label}]
      </Text>
      {desc ? <Text dimColor>{desc.targetSummary}</Text> : null}
      {showRisk ? (
        <Text color={riskColor(risk)} bold>
          {risk.toUpperCase()}
        </Text>
      ) : null}
    </Box>
  )
}

export type ComputerUseResultViewProps = {
  result: ComputerUseActionResult
  compact?: boolean
}

export function ComputerUseResultView({
  result,
  compact = false,
}: ComputerUseResultViewProps): React.ReactNode {
  if (!result.ok) {
    return (
      <Box flexDirection="row" gap={1}>
        <Text color="red" bold>
          ✗ {result.abortedByUser ? 'Aborted' : 'Failed'} ({result.action}):
        </Text>
        <Text color="red">{result.error ?? 'Unknown Computer Use error'}</Text>
      </Box>
    )
  }

  let detail = result.message ?? ''
  if (result.action === 'screenshot' && result.display) {
    detail = `Captured ${result.display.width}×${result.display.height} ${result.mediaType ?? 'image/png'}`
  } else if (result.cursor) {
    detail = `Cursor at (${result.cursor.x}, ${result.cursor.y})`
  } else if (result.windows) {
    detail = `${result.windows.length} window(s) visible`
  } else if (result.focusedWindow) {
    detail = `Focused "${result.focusedWindow.title}"`
  }

  return (
    <Box flexDirection="column">
      <Box flexDirection="row" gap={1}>
        <Text color="green" bold>
          ✓ {result.action}
        </Text>
        {detail ? <Text dimColor>{detail}</Text> : null}
      </Box>
      {!compact && result.windows && result.windows.length > 0 ? (
        <Box flexDirection="column" paddingLeft={2}>
          {result.windows.slice(0, 5).map(win => (
            <Text key={win.id} dimColor>
              • {win.title}
              {win.appName ? ` (${win.appName})` : ''}
            </Text>
          ))}
        </Box>
      ) : null}
    </Box>
  )
}
