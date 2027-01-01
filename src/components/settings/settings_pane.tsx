import React, { useCallback, useState } from 'react'
import { Box } from '../../ink/components/box.js'
import { useInput } from '../../ink/hooks/use_input.js'
import type {
  CommandResultDisplay,
  LocalJsxCommandContext,
} from '../../types/command.js'
import { Pane } from '../design_system/pane.js'
import { ThemedText } from '../design_system/themed_text.js'
import { ConfigTab } from './config_tab.js'
import { StatusTab } from './status_tab.js'
import { UsageTab } from './usage_tab.js'

export type SettingsTabId = 'Status' | 'Config' | 'Usage'

const TAB_ORDER: readonly SettingsTabId[] = ['Status', 'Config', 'Usage']

export type SettingsPaneProps = {
  defaultTab?: SettingsTabId
  context?: LocalJsxCommandContext
  onClose: (
    result?: string,
    options?: { display?: CommandResultDisplay },
  ) => void
}

/**
 * Unified `v1`-parity 3-tab `<SettingsPane>` (`Status` | `Config` | `Usage`)
 * backing `/status`, `/config` (`/settings`), and `/usage`.
 */
export function SettingsPane({
  defaultTab = 'Config',
  context,
  onClose,
}: SettingsPaneProps): React.ReactNode {
  const [selectedTab, setSelectedTab] = useState<SettingsTabId>(defaultTab)
  const [tabsHidden, setTabsHidden] = useState(false)
  const [configOwnsEsc, setConfigOwnsEsc] = useState(false)
  const [configChangesSummary, setConfigChangesSummary] = useState<
    string | undefined
  >(undefined)
  const [headerFocused, setHeaderFocused] = useState<boolean>(
    defaultTab !== 'Config',
  )

  const cycleTab = useCallback((delta: 1 | -1) => {
    setSelectedTab(curr => {
      const idx = TAB_ORDER.indexOf(curr)
      const next =
        TAB_ORDER[(idx + delta + TAB_ORDER.length) % TAB_ORDER.length] ??
        'Status'
      setHeaderFocused(next !== 'Config')
      return next
    })
  }, [])

  useInput(
    (_input, key, event) => {
      if (tabsHidden) return

      // Tab / Shift+Tab always switches between Status | Config | Usage
      if (key.tab) {
        cycleTab(key.shift ? -1 : 1)
        event.stopImmediatePropagation()
        return
      }

      // Left / Right switches tabs when on Status, Usage, or when tab header is focused
      if (
        (key.leftArrow || key.rightArrow) &&
        (selectedTab !== 'Config' || headerFocused)
      ) {
        cycleTab(key.leftArrow ? -1 : 1)
        event.stopImmediatePropagation()
        return
      }

      // Esc closes Settings when Config's search/submenu does not own Esc
      if (key.escape && !(selectedTab === 'Config' && configOwnsEsc)) {
        onClose(
          configChangesSummary,
          configChangesSummary ? undefined : { display: 'skip' },
        )
        event.stopImmediatePropagation()
      }
    },
    { isActive: !tabsHidden },
  )

  return (
    <Pane color="permission">
      <Box flexDirection="column" gap={1} width="100%">
        {!tabsHidden ? (
          <Box flexDirection="row" gap={2}>
            <ThemedText bold color="permission">
              Settings:
            </ThemedText>
            {TAB_ORDER.map(tab => {
              const active = tab === selectedTab
              const headerActive =
                active && (selectedTab !== 'Config' || headerFocused)
              return (
                <ThemedText
                  key={tab}
                  bold={active}
                  underline={active}
                  inverse={active && selectedTab === 'Config' && headerFocused}
                  color={headerActive ? 'suggestion' : active ? 'claude' : 'inactive'}
                >
                  {active ? `[${tab}]` : tab}
                </ThemedText>
              )
            })}
            <ThemedText dimColor>(tab to cycle)</ThemedText>
          </Box>
        ) : null}

        {selectedTab === 'Status' ? <StatusTab context={context} /> : null}

        {selectedTab === 'Config' ? (
          <ConfigTab
            context={context}
            isActive={selectedTab === 'Config'}
            headerFocused={headerFocused}
            onFocusHeader={() => setHeaderFocused(true)}
            onEnterContent={() => setHeaderFocused(false)}
            onSubmenuOpenChange={setTabsHidden}
            onOwnsEscapeChange={setConfigOwnsEsc}
            onChangesSummaryChange={setConfigChangesSummary}
            onClose={summary =>
              onClose(
                summary ?? configChangesSummary,
                summary || configChangesSummary
                  ? undefined
                  : { display: 'skip' },
              )
            }
          />
        ) : null}

        {selectedTab === 'Usage' ? <UsageTab context={context} /> : null}
      </Box>
    </Pane>
  )
}
