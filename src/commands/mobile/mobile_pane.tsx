import React, { useState } from 'react'
import { getSessionId } from '../../bootstrap/state.js'
import {
  buildBridgeConnectUrl,
  buildBridgeSessionUrl,
  renderTerminalQrBlock,
} from '../../bridge/bridge_status_util.js'
import { getReplBridgeHandle } from '../../bridge/repl_bridge_handle.js'
import { Pane } from '../../components/design_system/pane.js'
import { ThemedText } from '../../components/design_system/themed_text.js'
import { Box } from '../../ink/components/box.js'
import { useInput } from '../../ink/hooks/use_input.js'

type MobilePlatform = 'ios' | 'android'

export function MobileQrPane({
  onClose,
}: {
  onClose: () => void
}): React.ReactNode {
  const [platform, setPlatform] = useState<MobilePlatform>('ios')
  const handle = getReplBridgeHandle()
  const sessionId = getSessionId() || 'current'

  const targetUrl = handle
    ? handle.bridgeSessionId
      ? buildBridgeSessionUrl(handle.bridgeSessionId, handle.sessionIngressUrl)
      : buildBridgeConnectUrl(handle.environmentId, handle.sessionIngressUrl)
    : `copilot://mobile?platform=${platform}&session=${encodeURIComponent(sessionId)}`

  const qr = renderTerminalQrBlock(targetUrl)

  useInput((input, key, event) => {
    if (key.escape || input === 'q' || (key.ctrl && input === 'c')) {
      onClose()
      event.stopImmediatePropagation()
      return
    }
    if (key.tab || key.leftArrow || key.rightArrow) {
      setPlatform(prev => (prev === 'ios' ? 'android' : 'ios'))
      event.stopImmediatePropagation()
    }
  })

  return (
    <Pane>
      <Box flexDirection="column" gap={1}>
        <ThemedText bold>Connect Mobile Companion (/mobile)</ThemedText>
        <ThemedText>{qr}</ThemedText>
        <Box flexDirection="row" gap={2}>
          <ThemedText>
            <ThemedText
              bold={platform === 'ios'}
              underline={platform === 'ios'}
              color={platform === 'ios' ? 'suggestion' : 'inactive'}
            >
              iOS
            </ThemedText>
            <ThemedText dimColor> / </ThemedText>
            <ThemedText
              bold={platform === 'android'}
              underline={platform === 'android'}
              color={platform === 'android' ? 'suggestion' : 'inactive'}
            >
              Android
            </ThemedText>
          </ThemedText>
          <ThemedText dimColor>(tab to switch, esc to close)</ThemedText>
        </Box>
        <ThemedText dimColor>{targetUrl}</ThemedText>
      </Box>
    </Pane>
  )
}
