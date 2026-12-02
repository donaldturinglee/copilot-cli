import {
  buildBridgeConnectUrl,
  buildBridgeSessionUrl,
  renderTerminalQrBlock,
} from '../../bridge/bridge_status_util.js'
import { getReplBridgeHandle } from '../../bridge/repl_bridge_handle.js'
import { getClaudeAiBaseUrl } from '../../constants/product.js'
import type { Command, LocalCommandResult } from '../../types/command.js'

async function callMobileCommand(): Promise<LocalCommandResult> {
  const handle = getReplBridgeHandle()
  const targetUrl = handle
    ? handle.bridgeSessionId
      ? buildBridgeSessionUrl(handle.bridgeSessionId, handle.sessionIngressUrl)
      : buildBridgeConnectUrl(handle.environmentId, handle.sessionIngressUrl)
    : `${getClaudeAiBaseUrl()}/mobile`

  const qr = renderTerminalQrBlock(targetUrl)
  return {
    type: 'text',
    value: `Scan to continue on mobile:\n${qr}\n\nURL: ${targetUrl}`,
  }
}

export const mobileCommand: Command = {
  type: 'local',
  name: 'mobile',
  aliases: ['ios', 'android'],
  description: 'Display a QR code and link to connect from the mobile app',
  supportsNonInteractive: false,
  load: async () => ({ call: callMobileCommand }),
}
