import React from 'react'
import { useMainLoopModel } from '../../hooks/use_main_loop_model.js'
import { useTerminalSize } from '../../hooks/use_terminal_size.js'
import { Box } from '../../ink/components/box.js'
import { Text } from '../../ink/components/text.js'
import { stringWidth } from '../../ink/string_width.js'
import { useAppState } from '../../state/app_state.js'
import { isFullscreenEnvEnabled } from '../../utilities/fullscreen.js'
import {
  formatModelAndBilling,
  getLogoDisplayData,
  truncatePath,
  truncateToWidth,
} from '../../utilities/logo_v2_utils.js'
import { ThemedText } from '../design_system/themed_text.js'
import { OffscreenFreeze } from '../offscreen_freeze.js'
import { AnimatedClawd } from './animated_clawd.js'
import { Clawd } from './clawd.js'

export type CondensedLogoProps = {
  version?: string
  model?: string | null
  cwd?: string
  fullscreen?: boolean
}

export function CondensedLogo({
  version: propVersion,
  model: propModel,
  cwd: propCwd,
  fullscreen,
}: CondensedLogoProps = {}): React.ReactNode {
  const { columns } = useTerminalSize()
  const agent = useAppState(s => s.agent)
  const effortValue = useAppState(s => s.effortValue)
  const hookModel = useMainLoopModel()
  const model = propModel ?? hookModel

  const displayData = getLogoDisplayData({
    version: propVersion,
    model,
    cwd: propCwd,
  })
  const agentName = agent ?? displayData.agentName
  const textWidth = Math.max(columns - 15, 20)

  const versionPrefix = 'Copilot CLI v'
  const truncatedVersion = truncateToWidth(
    displayData.version,
    Math.max(textWidth - versionPrefix.length, 6),
  )

  const effortSuffix = effortValue ? ` (${effortValue})` : ''
  const { shouldSplit, truncatedModel, truncatedBilling } =
    formatModelAndBilling(
      displayData.modelDisplayName + effortSuffix,
      displayData.providerLabel,
      textWidth,
    )

  const separator = ' · '
  const atPrefix = '@'
  const cwdAvailableWidth = agentName
    ? textWidth - atPrefix.length - stringWidth(agentName) - separator.length
    : textWidth
  const truncatedCwd = truncatePath(
    displayData.cwd,
    Math.max(cwdAvailableWidth, 10),
  )
  const useAnimated = fullscreen ?? isFullscreenEnvEnabled()

  return (
    <OffscreenFreeze frozen={false}>
      <Box flexDirection="row" gap={2} alignItems="center">
        {useAnimated ? <AnimatedClawd /> : <Clawd />}
        <Box flexDirection="column">
          <Text>
            <ThemedText bold>Copilot CLI</ThemedText>{' '}
            <ThemedText dimColor>v{truncatedVersion}</ThemedText>
          </Text>
          {shouldSplit ? (
            <>
              <ThemedText dimColor>{truncatedModel}</ThemedText>
              <ThemedText dimColor>{truncatedBilling}</ThemedText>
            </>
          ) : (
            <ThemedText dimColor>
              {truncatedModel} · {truncatedBilling}
            </ThemedText>
          )}
          <ThemedText dimColor>
            {agentName ? `@${agentName} · ${truncatedCwd}` : truncatedCwd}
          </ThemedText>
        </Box>
      </Box>
    </OffscreenFreeze>
  )
}
