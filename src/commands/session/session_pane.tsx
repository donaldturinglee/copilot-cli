import React from 'react'
import { getSessionId } from '../../bootstrap/state.js'
import { renderTerminalQrBlock } from '../../bridge/bridge_status_util.js'
import { getReplBridgeHandle } from '../../bridge/repl_bridge_handle.js'
import { Pane } from '../../components/design_system/pane.js'
import { ThemedText } from '../../components/design_system/themed_text.js'
import { getRemoteSessionUrl } from '../../constants/product.js'
import { Box } from '../../ink/components/box.js'
import { useInput } from '../../ink/hooks/use_input.js'
import { getCwd } from '../../utilities/cwd.js'

export function SessionInfoPane({
  onClose,
}: {
  onClose: () => void
}): React.ReactNode {
  const localId = getSessionId() || '(ephemeral)'
  const bridge = getReplBridgeHandle()
  const remoteUrl = bridge
    ? getRemoteSessionUrl(bridge.bridgeSessionId, bridge.sessionIngressUrl)
    : null

  useInput((input, key, event) => {
    if (key.escape || key.return || input === 'q') {
      onClose()
      event.stopImmediatePropagation()
    }
  })

  return (
    <Pane>
      <Box flexDirection="column" gap={1}>
        <ThemedText bold>Session Information (/session)</ThemedText>
        <Box flexDirection="column">
          <ThemedText>
            <ThemedText bold>Session ID: </ThemedText>
            {localId}
          </ThemedText>
          <ThemedText dimColor>Workspace: {getCwd()}</ThemedText>
        </Box>

        {remoteUrl ? (
          <Box flexDirection="column" gap={1}>
            <ThemedText>{renderTerminalQrBlock(remoteUrl)}</ThemedText>
            <ThemedText>
              <ThemedText dimColor>Open in browser: </ThemedText>
              <ThemedText color="suggestion">{remoteUrl}</ThemedText>
            </ThemedText>
          </Box>
        ) : (
          <ThemedText dimColor>
            Local CLI session (not connected to Remote Control · run /remote-control to share)
          </ThemedText>
        )}

        <ThemedText dimColor>(press esc to close)</ThemedText>
      </Box>
    </Pane>
  )
}
