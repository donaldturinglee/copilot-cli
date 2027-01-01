import { existsSync } from 'fs'
import React from 'react'
import { useTerminalSize } from '../../hooks/use_terminal_size.js'
import { Box } from '../../ink/components/box.js'
import { useAppState, useSetAppState } from '../../state/app_state.js'
import { applySettingsChange } from '../../utilities/settings/apply_settings_change.js'
import { updateSettingsForSource } from '../../utilities/settings/settings.js'
import { Select } from '../custom_select/select.js'
import { Dialog } from '../design_system/dialog.js'
import { Tab, Tabs } from '../design_system/tabs.js'
import { ThemedText } from '../design_system/themed_text.js'

export type SandboxDialogProps = {
  onClose: (summary?: string) => void
}

function hasSystemBin(bin: string): boolean {
  const dirs = (process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin').split(':')
  return dirs.some(d => d && existsSync(`${d}/${bin}`))
}

export function SandboxDialog({ onClose }: SandboxDialogProps): React.ReactNode {
  const { columns } = useTerminalSize()
  const settings = useAppState(s => s.settings)
  const setAppState = useSetAppState()
  const enabled = Boolean(settings.sandbox?.enabled)
  const autoAllow = Boolean(settings.sandbox?.autoAllowBashIfSandboxed)
  const allowUnsandboxed =
    settings.sandbox?.allowUnsandboxedCommands !== false
  const excluded = settings.sandbox?.excludedCommands ?? []

  return (
    <Dialog
      title="Sandbox Configuration (/sandbox)"
      width={Math.min(72, columns)}
      overlayId="sandbox-dialog"
      onCancel={() => onClose()}
    >
      <Tabs color="permission" defaultTabId="mode">
        <Tab id="mode" title="Mode">
          <Box flexDirection="column" gap={1}>
            <ThemedText>
              OS Sandbox: {enabled ? 'Enabled' : 'Disabled'} · Auto-allow
              sandboxed Bash: {autoAllow ? 'ON' : 'OFF'}
            </ThemedText>
            <Select
              options={[
                {
                  label: enabled ? 'Disable OS sandbox' : 'Enable OS sandbox',
                  value: 'toggle_enabled',
                },
                {
                  label: autoAllow
                    ? 'Disable auto-allow for sandboxed Bash'
                    : 'Enable auto-allow for sandboxed Bash',
                  value: 'toggle_auto',
                },
                { label: 'Close', value: 'close' },
              ]}
              onChange={choice => {
                if (choice === 'toggle_enabled') {
                  updateSettingsForSource('userSettings', {
                    sandbox: { enabled: !enabled },
                  })
                  applySettingsChange('userSettings', setAppState)
                  onClose(`Sandbox ${!enabled ? 'enabled' : 'disabled'}.`)
                } else if (choice === 'toggle_auto') {
                  updateSettingsForSource('userSettings', {
                    sandbox: { autoAllowBashIfSandboxed: !autoAllow },
                  })
                  applySettingsChange('userSettings', setAppState)
                  onClose(
                    `Sandbox auto-allow ${!autoAllow ? 'enabled' : 'disabled'}.`,
                  )
                } else {
                  onClose()
                }
              }}
            />
          </Box>
        </Tab>
        <Tab id="config" title="Dependencies & Config">
          <Box flexDirection="column">
            <ThemedText bold>System dependencies:</ThemedText>
            <ThemedText dimColor>
              • bwrap: {hasSystemBin('bwrap') ? 'available' : 'not found'}
            </ThemedText>
            <ThemedText dimColor>
              • rg: {hasSystemBin('rg') ? 'available' : 'not found'}
            </ThemedText>
            <ThemedText dimColor>
              • socat: {hasSystemBin('socat') ? 'available' : 'not found'}
            </ThemedText>
            <ThemedText bold>Overrides:</ThemedText>
            <ThemedText dimColor>
              • allowUnsandboxedCommands: {allowUnsandboxed ? 'true' : 'false'}
            </ThemedText>
            <ThemedText dimColor>
              • excludedCommands:{' '}
              {excluded.length > 0 ? excluded.join(', ') : '(none)'}
            </ThemedText>
          </Box>
        </Tab>
      </Tabs>
    </Dialog>
  )
}
