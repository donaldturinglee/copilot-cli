import React, { useEffect, useState } from 'react'
import { useMainLoopModel } from '../hooks/use_main_loop_model.js'
import { useTerminalSize } from '../hooks/use_terminal_size.js'
import { colorize } from '../ink/colorize.js'
import { Box } from '../ink/components/box.js'
import { stringWidth } from '../ink/string_width.js'
import { useAppState } from '../state/app_state.js'
import type { LogOption } from '../types/logs.js'
import { getCwd } from '../utilities/cwd.js'
import {
  calculateLayoutDimensions,
  calculateOptimalLeftWidth,
  formatWelcomeMessage,
  getLayoutMode,
  getLogoDisplayData,
  getRecentActivity,
  getRecentActivitySync,
  truncatePath,
  truncateToWidth,
} from '../utilities/logo_v2_utils.js'
import type { ApiProvider } from '../utilities/model/providers.js'
import { ThemedBox } from './design_system/themed_box.js'
import { ThemedText } from './design_system/themed_text.js'
import { useTheme } from './design_system/theme_provider.js'
import { Clawd } from './logo_v2/clawd.js'
import { CondensedLogo } from './logo_v2/condensed_logo.js'
import { FeedColumn } from './logo_v2/feed_column.js'
import {
  createProjectOnboardingFeed,
  createRecentActivityFeed,
  createWhatsNewFeed,
  getDefaultOnboardingSteps,
} from './logo_v2/feed_configs.js'
import { OffscreenFreeze } from './offscreen_freeze.js'

const LEFT_PANEL_MAX_WIDTH = 50

export type LogoV2Props = {
  version?: string
  model?: string | null
  provider?: ApiProvider
  gitBranch?: string | null
  cwd?: string
  permissionMode?: string
  compact?: boolean
  showTips?: boolean
  username?: string | null
  activities?: readonly LogOption[]
  releaseNotes?: readonly string[]
  fullscreen?: boolean
}

/**
 * 1:1 `v1` LogoV2 welcome banner featuring:
 * - Embedded `Copilot CLI vX.Y.Z` top border title (`borderText`)
 * - 2-panel horizontal split (`>= 70` cols): centered greeting + 9-col `<Clawd />`
 *   pixel mascot + model/provider & cwd on the left; dimmed vertical `claude`
 *   rule + `<FeedColumn />` (`Tips for getting started` & `Recent activity`) on the right
 * - Compact single-column `<Clawd />` card on narrow terminals (`< 70` cols)
 * - `<CondensedLogo />` compact header row once conversation begins (`compact={true}`)
 */
export function LogoV2({
  version: propVersion,
  model: propModel,
  cwd: propCwd,
  compact = false,
  showTips = true,
  username = null,
  activities: propActivities,
  releaseNotes = [],
  fullscreen,
}: LogoV2Props = {}): React.ReactNode {
  const { columns } = useTerminalSize()
  const [themeName] = useTheme()
  const hookModel = useMainLoopModel()
  const agent = useAppState(s => s.agent)
  const effortValue = useAppState(s => s.effortValue)

  const [loadedActivities, setLoadedActivities] = useState<LogOption[]>(() =>
    getRecentActivitySync(),
  )
  useEffect(() => {
    if (propActivities !== undefined || process.env.NODE_ENV === 'test') return
    let cancelled = false
    void getRecentActivity().then(logs => {
      if (!cancelled) setLoadedActivities(logs)
    })
    return () => {
      cancelled = true
    }
  }, [propActivities])

  const effectiveCwd = propCwd ?? getCwd()
  const effectiveModel = propModel ?? hookModel

  if (compact) {
    return (
      <CondensedLogo
        version={propVersion}
        model={effectiveModel}
        cwd={effectiveCwd}
        fullscreen={fullscreen}
      />
    )
  }

  const displayData = getLogoDisplayData({
    version: propVersion,
    model: effectiveModel,
    cwd: effectiveCwd,
  })
  const agentName = agent ?? displayData.agentName
  const effortSuffix = effortValue ? ` (${effortValue})` : ''
  const modelDisplayName = truncateToWidth(
    displayData.modelDisplayName + effortSuffix,
    LEFT_PANEL_MAX_WIDTH - 16,
  )

  const layoutMode = getLayoutMode(columns)
  const borderTitle = ` ${colorize('Copilot CLI', 'claude', 'foreground', themeName)} ${colorize(`v${displayData.version}`, 'inactive', 'foreground', themeName)} `
  const compactBorderTitle = colorize(
    ' Copilot CLI ',
    'claude',
    'foreground',
    themeName,
  )

  if (layoutMode === 'compact') {
    const layoutWidth = 4
    let welcomeMessage = formatWelcomeMessage(username)
    if (stringWidth(welcomeMessage) > columns - layoutWidth) {
      welcomeMessage = formatWelcomeMessage(null)
    }
    const separator = ' · '
    const cwdAvailableWidth = agentName
      ? columns - layoutWidth - 1 - stringWidth(agentName) - separator.length
      : columns - layoutWidth
    const truncatedCwd = truncatePath(
      effectiveCwd,
      Math.max(cwdAvailableWidth, 10),
    )

    return (
      <OffscreenFreeze frozen={false}>
        <ThemedBox
          flexDirection="column"
          borderStyle="round"
          borderColor="claude"
          borderText={{
            content: compactBorderTitle,
            position: 'top',
            align: 'start',
            offset: 1,
          }}
          paddingX={1}
          paddingY={1}
          alignItems="center"
          width={columns}
        >
          <ThemedText bold>{welcomeMessage}</ThemedText>
          <Box marginY={1}>
            <Clawd />
          </Box>
          <ThemedText dimColor>{modelDisplayName}</ThemedText>
          <ThemedText dimColor>{displayData.providerLabel}</ThemedText>
          <ThemedText dimColor>
            {agentName ? `@${agentName} · ${truncatedCwd}` : truncatedCwd}
          </ThemedText>
        </ThemedBox>
      </OffscreenFreeze>
    )
  }

  const welcomeMessage = formatWelcomeMessage(username)
  const modelLine = `${modelDisplayName} · ${displayData.providerLabel}`
  const cwdAvailableWidth = agentName
    ? LEFT_PANEL_MAX_WIDTH - 1 - stringWidth(agentName) - 3
    : LEFT_PANEL_MAX_WIDTH
  const truncatedCwd = truncatePath(
    effectiveCwd,
    Math.max(cwdAvailableWidth, 10),
  )
  const cwdLine = agentName ? `@${agentName} · ${truncatedCwd}` : truncatedCwd
  const optimalLeftWidth = calculateOptimalLeftWidth(
    welcomeMessage,
    cwdLine,
    modelLine,
  )
  const { leftWidth, rightWidth } = calculateLayoutDimensions(
    columns,
    layoutMode,
    optimalLeftWidth,
  )

  const activities = propActivities ?? loadedActivities
  const feeds = showTips
    ? [
        createProjectOnboardingFeed(
          getDefaultOnboardingSteps(effectiveCwd),
          effectiveCwd,
        ),
        createRecentActivityFeed(activities),
      ]
    : [
        createRecentActivityFeed(activities),
        createWhatsNewFeed(releaseNotes),
      ]

  return (
    <OffscreenFreeze frozen={false}>
      <ThemedBox
        flexDirection="column"
        borderStyle="round"
        borderColor="claude"
        borderText={{
          content: borderTitle,
          position: 'top',
          align: 'start',
          offset: 3,
        }}
      >
        <Box flexDirection="row" paddingX={1} gap={1}>
          {/* Left Panel */}
          <Box
            flexDirection="column"
            width={leftWidth}
            justifyContent="space-between"
            alignItems="center"
            minHeight={9}
          >
            <Box marginTop={1}>
              <ThemedText bold>{welcomeMessage}</ThemedText>
            </Box>
            <Clawd />
            <Box flexDirection="column" alignItems="center">
              <ThemedText dimColor>{modelLine}</ThemedText>
              <ThemedText dimColor>{cwdLine}</ThemedText>
            </Box>
          </Box>

          {/* Vertical Divider */}
          <ThemedBox
            height="100%"
            borderStyle="single"
            borderColor="claude"
            borderDimColor={true}
            borderTop={false}
            borderBottom={false}
            borderLeft={false}
          />

          {/* Right Panel — Tips / Recent Activity / What's New */}
          <FeedColumn feeds={feeds} maxWidth={rightWidth} />
        </Box>
      </ThemedBox>
    </OffscreenFreeze>
  )
}
