import React, { useState } from 'react'
import { Select } from '../../components/custom_select/select.js'
import { Dialog } from '../../components/design_system/dialog.js'
import { ThemedText } from '../../components/design_system/themed_text.js'
import { Box } from '../../ink/components/box.js'
import type { DetectedIdeInfo } from '../../utilities/ide.js'

export type IdePickerAction = 'connect' | 'disconnect' | 'open_diff'

export type IdePickerProps = {
  instances: readonly DetectedIdeInfo[]
  connectedPort?: number | null
  onConnect?: (instance: DetectedIdeInfo) => Promise<boolean> | boolean
  onDisconnect?: (instance: DetectedIdeInfo) => Promise<void> | void
  onOpenDiffTest?: (instance: DetectedIdeInfo) => Promise<boolean> | boolean
  onDone?: (summary?: string) => void
  onCancel: () => void
}

export function IdePicker({
  instances,
  connectedPort = null,
  onConnect,
  onDisconnect,
  onOpenDiffTest,
  onDone,
  onCancel,
}: IdePickerProps): React.ReactNode {
  const [activePort, setActivePort] = useState<number | null>(connectedPort)
  const [statusMessage, setStatusMessage] = useState<string | null>(null)

  if (instances.length === 0) {
    return (
      <Dialog
        title="IDE Bridge Integration (/ide)"
        subtitle="No running IDE bridge instances detected · Esc to close"
        width={76}
        overlayId="ide-picker"
        onCancel={onCancel}
      >
        <ThemedText dimColor>
          No running VS Code or JetBrains IDE bridge lockfiles were found for
          this workspace.
        </ThemedText>
      </Dialog>
    )
  }

  const options: Array<{
    label: string
    value: string
    description: string
  }> = []

  for (const inst of instances) {
    const isConnected = activePort === inst.port
    const folderSummary =
      inst.workspaceFolders.length > 0
        ? inst.workspaceFolders.join(', ')
        : 'global'

    options.push({
      label: isConnected
        ? `Reconnect ${inst.name} (port ${inst.port})`
        : `Connect to ${inst.name} (port ${inst.port})`,
      value: `connect:${inst.port}`,
      description: folderSummary,
    })

    if (isConnected) {
      options.push({
        label: `Open Diff Test in ${inst.name} (port ${inst.port})`,
        value: `open_diff:${inst.port}`,
        description: 'Send a sample diff preview tab over the IDE bridge',
      })
      options.push({
        label: `Disconnect from ${inst.name} (port ${inst.port})`,
        value: `disconnect:${inst.port}`,
        description: 'Close active WebSocket bridge connection',
      })
    } else {
      options.push({
        label: `Open Diff Test in ${inst.name} (port ${inst.port})`,
        value: `open_diff:${inst.port}`,
        description: 'Test diff preview via IDE bridge RPC',
      })
    }
  }

  const handleAction = async (encoded: string) => {
    const colonIdx = encoded.indexOf(':')
    if (colonIdx === -1) return
    const action = encoded.slice(0, colonIdx) as IdePickerAction
    const port = Number.parseInt(encoded.slice(colonIdx + 1), 10)
    const target = instances.find(i => i.port === port)
    if (!target) return

    try {
      if (action === 'connect') {
        const ok = onConnect ? await onConnect(target) : true
        if (ok) {
          setActivePort(target.port)
          const msg = `Connected to ${target.name} (port ${target.port}).`
          setStatusMessage(msg)
          onDone?.(msg)
        } else {
          setStatusMessage(
            `Failed to connect to ${target.name} on port ${target.port}.`,
          )
        }
      } else if (action === 'disconnect') {
        await onDisconnect?.(target)
        if (activePort === target.port) {
          setActivePort(null)
        }
        const msg = `Disconnected from ${target.name} (port ${target.port}).`
        setStatusMessage(msg)
        onDone?.(msg)
      } else if (action === 'open_diff') {
        const ok = onOpenDiffTest ? await onOpenDiffTest(target) : false
        const msg = ok
          ? `Opened test diff in ${target.name} (port ${target.port}).`
          : `Could not open test diff in ${target.name} (port ${target.port}).`
        setStatusMessage(msg)
        if (ok) {
          onDone?.(msg)
        }
      }
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <Dialog
      title="IDE Bridge Integration (/ide)"
      subtitle="Manage live IDE WebSocket bridge connections · Esc to close"
      width={78}
      overlayId="ide-picker"
      onCancel={onCancel}
    >
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="column">
          <ThemedText bold>Discovered IDE Instances</ThemedText>
          {instances.map(inst => {
            const isConnected = activePort === inst.port
            const folders =
              inst.workspaceFolders.length > 0
                ? inst.workspaceFolders.join(', ')
                : 'global'
            const badge = isConnected ? '● [Connected]' : '○ [Available]'
            return (
              <Box key={inst.port} flexDirection="column">
                <ThemedText color={isConnected ? 'success' : undefined}>
                  {badge} {inst.name} (port {inst.port})
                </ThemedText>
                <ThemedText dimColor>  Workspace: {folders}</ThemedText>
              </Box>
            )
          })}
        </Box>

        <Select
          options={options}
          onChange={val => {
            void handleAction(val)
          }}
          onCancel={onCancel}
        />

        {statusMessage ? <ThemedText>{statusMessage}</ThemedText> : null}
      </Box>
    </Dialog>
  )
}
