import React, { useState } from 'react'
import {
  buildBridgeConnectUrl,
  buildBridgeSessionUrl,
  formatBridgeStatusSummary,
  renderTerminalQrBlock,
} from '../bridge/bridge_status_util.js'
import type { BridgeState } from '../bridge/types.js'
import { Box } from '../ink/components/box.js'
import { useInput } from '../ink/hooks/use_input.js'
import { Byline } from './design_system/byline.js'
import { Dialog } from './design_system/dialog.js'
import { KeyboardShortcutHint } from './design_system/keyboard_shortcut_hint.js'
import { ThemedText } from './design_system/themed_text.js'

export type BridgeDialogProps = {
  state: BridgeState | 'disconnected'
  sessionId?: string
  environmentId?: string
  ingressUrl?: string
  error?: string
  onToggleConnect?: () => void
  onDisconnect?: () => void
  onClose: () => void
}

export function BridgeDialog({
  state,
  sessionId,
  environmentId,
  ingressUrl,
  error,
  onToggleConnect,
  onDisconnect,
  onClose,
}: BridgeDialogProps): React.ReactNode {
  const [showQr, setShowQr] = useState(false)

  const sessionUrl = sessionId
    ? buildBridgeSessionUrl(sessionId, ingressUrl)
    : undefined
  const connectUrl = environmentId
    ? buildBridgeConnectUrl(environmentId, ingressUrl)
    : sessionUrl
  const activeUrl = sessionUrl ?? connectUrl

  useInput((input, key, event) => {
    if (input === 'q' && activeUrl) {
      setShowQr(prev => !prev)
      event.stopImmediatePropagation()
      return
    }
    if (input === 'd' && state !== 'disconnected' && onDisconnect) {
      onDisconnect()
      event.stopImmediatePropagation()
      return
    }
    if ((key.return || input === ' ') && onToggleConnect) {
      onToggleConnect()
      event.stopImmediatePropagation()
    }
  })

  const summary = formatBridgeStatusSummary({
    connected: state === 'ready' || state === 'connected',
    sessionActive: state === 'connected',
    reconnecting: state === 'reconnecting',
    sessionUrl,
    connectUrl,
    environmentId,
    error,
  })

  return (
    <Dialog
      title="Remote Control Bridge (/remote-control)"
      overlayId="bridge-dialog"
      onCancel={onClose}
      footer={
        <Byline>
          <KeyboardShortcutHint shortcut="Enter" action="to toggle" />
          {activeUrl ? (
            <KeyboardShortcutHint shortcut="q" action="toggle QR" />
          ) : null}
          {state !== 'disconnected' && onDisconnect ? (
            <KeyboardShortcutHint shortcut="d" action="disconnect" />
          ) : null}
          <KeyboardShortcutHint shortcut="Esc" action="to close" />
        </Byline>
      }
    >
      <Box flexDirection="column" gap={1}>
        <ThemedText>{summary}</ThemedText>
        {activeUrl ? (
          <ThemedText color="suggestion">URL: {activeUrl}</ThemedText>
        ) : null}
        {showQr && activeUrl ? (
          <Box flexDirection="column">
            <ThemedText>{renderTerminalQrBlock(activeUrl)}</ThemedText>
          </Box>
        ) : null}
      </Box>
    </Dialog>
  )
}
