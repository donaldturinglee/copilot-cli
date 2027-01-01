import React from 'react'
import type { ThemeColorKey } from '../../components/design_system/color.js'
import { ThemedText } from '../../components/design_system/themed_text.js'
import { Box } from '../../ink/components/box.js'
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

function riskColor(risk: ComputerUseRiskLevel): ThemeColorKey {
  if (risk === 'high') return 'error'
  if (risk === 'medium') return 'warning'
  return 'success'
}

export function ComputerUseActionBadge({
  action,
  showRisk = true,
}: ComputerUseActionBadgeProps): React.ReactNode {
  const risk = classifyComputerUseRisk(action)
  const desc =
    typeof action === 'string' ? null : describeComputerUseAction(action)
  const label: string =
    typeof action === 'string' ? action : (desc?.label ?? action.action)

  return (
    <Box flexDirection="row" gap={1}>
      <ThemedText color="suggestion" bold>
        [Computer Use: {label}]
      </ThemedText>
      {desc ? <ThemedText dimColor>{desc.targetSummary}</ThemedText> : null}
      {showRisk ? (
        <ThemedText color={riskColor(risk)} bold>
          {risk.toUpperCase()}
        </ThemedText>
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
        <ThemedText color="error" bold>
          ✗ {result.abortedByUser ? 'Aborted' : 'Failed'} ({result.action}):
        </ThemedText>
        <ThemedText color="error">
          {result.error ?? 'Unknown Computer Use error'}
        </ThemedText>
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
        <ThemedText color="success" bold>
          ✓ {result.action}
        </ThemedText>
        {detail ? <ThemedText dimColor>{detail}</ThemedText> : null}
      </Box>
      {!compact && result.windows && result.windows.length > 0 ? (
        <Box flexDirection="column" paddingLeft={2}>
          {result.windows.slice(0, 5).map(win => (
            <ThemedText key={win.id} dimColor>
              • {win.title}
              {win.appName ? ` (${win.appName})` : ''}
            </ThemedText>
          ))}
        </Box>
      ) : null}
    </Box>
  )
}
