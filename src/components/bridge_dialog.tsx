import React, { useState } from 'react'
import {
  buildBridgeConnectUrl,
  buildBridgeSessionUrl,
  formatBridgeStatusSummary,
  renderTerminalQrBlock,
} from '../bridge/bridge_status_util.js'
import type { BridgeState } from '../bridge/types.js'
import { Box } from '../ink/components/box.js'
import { Text } from '../ink/components/text.js'
import { useInput } from '../ink/hooks/use_input.js'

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

  useInput((input, key) => {
    if (key.escape || input === 'c' && key.ctrl) {
      onClose()
      return
    }
    if (input === 'q' && activeUrl) {
      setShowQr(prev => !prev)
      return
    }
    if (input === 'd' && state !== 'disconnected' && onDisconnect) {
      onDisconnect()
      return
    }
    if ((key.return || input === ' ') && onToggleConnect) {
      onToggleConnect()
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
    <Box flexDirection="column" borderStyle="round" paddingX={1}>
      <Text bold color="cyan">
        Remote Control Bridge
      </Text>
      <Text>{summary}</Text>
      {activeUrl ? <Text dimColor>URL: {activeUrl}</Text> : null}
      {showQr && activeUrl ? (
        <Box marginTop={1} flexDirection="column">
          <Text dimColor>{renderTerminalQrBlock(activeUrl)}</Text>
        </Box>
      ) : null}
      <Box marginTop={1}>
        <Text dimColor>
          [Enter] Toggle · [q] QR Code · [d] Disconnect · [Esc] Close
        </Text>
      </Box>
    </Box>
  )
}
