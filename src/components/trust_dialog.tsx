import { existsSync } from 'fs'
import { homedir } from 'os'
import { join, resolve } from 'path'
import React, { useMemo } from 'react'
import { setSessionTrustAccepted } from '../bootstrap/state.js'
import { Box } from '../ink/components/box.js'
import { saveCurrentProjectConfig } from '../utilities/config.js'
import { Select } from './custom_select/index.js'
import { Dialog } from './design_system/dialog.js'
import { ThemedText } from './design_system/themed_text.js'

export type TrustDialogProps = {
  cwd: string
  onTrust: () => void
  onReject: () => void
  persist?: boolean
}

/**
 * Workspace trust security gate displayed before enabling project hooks,
 * project MCP servers, or project settings.
 */
export function TrustDialog({
  cwd,
  onTrust,
  onReject,
  persist = true,
}: TrustDialogProps): React.ReactNode {
  const isHomeDirectory = useMemo(() => {
    try {
      return resolve(cwd) === resolve(homedir())
    } catch {
      return false
    }
  }, [cwd])

  const detectedProjectConfigs = useMemo(() => {
    const items: string[] = []
    try {
      if (existsSync(join(cwd, '.mcp.json'))) {
        items.push('Project MCP servers (.mcp.json)')
      }
      if (
        existsSync(join(cwd, '.copilot', 'settings.json')) ||
        existsSync(join(cwd, '.copilot', 'settings.local.json'))
      ) {
        items.push('Project settings & hooks (.copilot/settings*.json)')
      }
    } catch {
      // ignore fs errors during pre-trust inspection
    }
    return items
  }, [cwd])

  const handleSelect = (choice: 'yes' | 'no'): void => {
    if (choice === 'yes') {
      setSessionTrustAccepted(true)
      // Never persist blanket trust for $HOME to disk (session-only, matching v1)
      if (persist && !isHomeDirectory) {
        saveCurrentProjectConfig(prev => ({
          ...prev,
          hasTrustDialogAccepted: true,
        }))
      }
      onTrust()
    } else {
      onReject()
    }
  }

  return (
    <Dialog
      title="Do you trust the files in this folder?"
      subtitle={cwd}
      borderColor="warning"
      onCancel={onReject}
    >
      <Box flexDirection="column" gap={1}>
        <ThemedText>
          Copilot CLI may read, edit, and execute files or configured hooks in
          this workspace. Only proceed if you trust the contents of this
          directory.
        </ThemedText>
        {isHomeDirectory ? (
          <ThemedText color="warning">
            Note: Home directory trust applies to this session only and will not
            be saved permanently.
          </ThemedText>
        ) : null}
        {detectedProjectConfigs.length > 0 ? (
          <Box flexDirection="column">
            {detectedProjectConfigs.map(item => (
              <ThemedText key={item} color="warning">
                • {item}
              </ThemedText>
            ))}
          </Box>
        ) : null}
        <Select<'yes' | 'no'>
          options={[
            {
              label: 'Yes, proceed and trust this folder',
              value: 'yes',
            },
            {
              label: 'No, exit',
              value: 'no',
            },
          ]}
          onChange={handleSelect}
          onCancel={onReject}
        />
      </Box>
    </Dialog>
  )
}
