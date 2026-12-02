import { getSessionId } from '../../bootstrap/state.js'
import { getReplBridgeHandle } from '../../bridge/repl_bridge_handle.js'
import { getRemoteSessionUrl } from '../../constants/product.js'
import type { Command, LocalCommandResult } from '../../types/command.js'

async function callSessionCommand(): Promise<LocalCommandResult> {
  const localId = getSessionId()
  const bridge = getReplBridgeHandle()
  const lines = [`Session ID: ${localId || '(none)'}`]
  if (bridge) {
    lines.push(`Bridge Session ID: ${bridge.bridgeSessionId}`)
    lines.push(
      `Remote URL: ${getRemoteSessionUrl(bridge.bridgeSessionId, bridge.sessionIngressUrl)}`,
    )
  }
  return { type: 'text', value: lines.join('\n') }
}

export const sessionCommand: Command = {
  type: 'local',
  name: 'session',
  description: 'Show current local and remote session identifiers and URLs',
  supportsNonInteractive: true,
  load: async () => ({ call: callSessionCommand }),
}
