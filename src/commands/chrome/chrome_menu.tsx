import React, { useState } from 'react'
import { setChromeFlagOverride } from '../../bootstrap/state.js'
import { Select } from '../../components/custom_select/select.js'
import { Dialog } from '../../components/design_system/dialog.js'
import { ThemedText } from '../../components/design_system/themed_text.js'
import { Box } from '../../ink/components/box.js'
import { isClaudeInChromeEnabled } from '../../utilities/claude_in_chrome/index.js'
import { getGlobalConfig, saveGlobalConfig } from '../../utilities/config.js'

export function BrowserIntegrationMenu({
  onDone,
}: {
  onDone: (msg?: string) => void
}): React.ReactNode {
  const [active, setActive] = useState(() => isClaudeInChromeEnabled())
  const [defaultOn, setDefaultOn] = useState(
    () => Boolean(getGlobalConfig().claudeInChromeDefaultEnabled),
  )

  return (
    <Dialog
      title="Copilot Browser Integration (/chrome)"
      subtitle="Inspect or toggle browser extension bridge"
      overlayId="chrome-menu"
      onCancel={() => onDone()}
    >
      <Box flexDirection="column" gap={1}>
        <ThemedText>
          Status:{' '}
          <ThemedText color={active ? 'success' : 'inactive'} bold>
            {active ? '● Enabled' : '○ Disabled'}
          </ThemedText>
          {' · '}Enabled by default: {defaultOn ? 'Yes' : 'No'}
        </ThemedText>

        <Select
          options={[
            {
              label: active
                ? 'Disable browser integration for this session'
                : 'Enable browser integration for this session',
              value: 'toggle-session',
            },
            {
              label: `Enabled by default: ${defaultOn ? 'Yes' : 'No'}`,
              value: 'toggle-default',
              description: 'Persist startup preference in global config',
            },
            {
              label: 'Close',
              value: 'close',
            },
          ]}
          onChange={action => {
            if (action === 'toggle-session') {
              const next = !active
              setChromeFlagOverride(next)
              setActive(next)
              onDone(
                `Copilot browser integration ${next ? 'enabled' : 'disabled'}.`,
              )
            } else if (action === 'toggle-default') {
              const next = !defaultOn
              saveGlobalConfig(c => ({
                ...c,
                claudeInChromeDefaultEnabled: next,
              }))
              setDefaultOn(next)
            } else {
              onDone()
            }
          }}
          onCancel={() => onDone()}
        />
      </Box>
    </Dialog>
  )
}
