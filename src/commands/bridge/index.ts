import {
  buildBridgeConnectUrl,
  buildBridgeSessionUrl,
  formatBridgeStatusSummary,
} from '../../bridge/bridge_status_util.js'
import { isBridgeEnabled } from '../../bridge/bridge_enabled.js'
import { initReplBridge } from '../../bridge/init_repl_bridge.js'
import {
  getReplBridgeHandle,
  setReplBridgeHandle,
} from '../../bridge/repl_bridge_handle.js'
import { REMOTE_CONTROL_DISCONNECTED_MSG } from '../../bridge/types.js'
import type { Command, LocalCommandResult } from '../../types/command.js'

async function callBridgeCommand(args: string): Promise<LocalCommandResult> {
  const trimmed = args.trim()
  const existing = getReplBridgeHandle()

  if (trimmed === 'off' || trimmed === 'disconnect' || trimmed === 'stop') {
    if (!existing) {
      return { type: 'text', value: 'Remote Control is not currently active.' }
    }
    setReplBridgeHandle(null)
    await existing.teardown()
    return { type: 'text', value: REMOTE_CONTROL_DISCONNECTED_MSG }
  }

  if (trimmed === 'status' && existing) {
    const sessionUrl = buildBridgeSessionUrl(
      existing.bridgeSessionId,
      existing.sessionIngressUrl,
    )
    const connectUrl = existing.environmentId
      ? buildBridgeConnectUrl(existing.environmentId, existing.sessionIngressUrl)
      : sessionUrl
    return {
      type: 'text',
      value: formatBridgeStatusSummary({
        connected: true,
        sessionActive: true,
        reconnecting: false,
        sessionUrl,
        connectUrl,
        environmentId: existing.environmentId || undefined,
      }),
    }
  }

  if (existing && !trimmed) {
    setReplBridgeHandle(null)
    await existing.teardown()
    return { type: 'text', value: REMOTE_CONTROL_DISCONNECTED_MSG }
  }

  const handle = await initReplBridge({
    initialName: trimmed || undefined,
  })
  if (!handle) {
    return {
      type: 'text',
      value:
        'Unable to start Remote Control. Ensure you are signed in with `/login` and Remote Control is enabled.',
    }
  }
  setReplBridgeHandle(handle)
  const sessionUrl = buildBridgeSessionUrl(
    handle.bridgeSessionId,
    handle.sessionIngressUrl,
  )
  return {
    type: 'text',
    value: `Remote Control active: ${sessionUrl}`,
  }
}

export const bridgeCommand: Command = {
  type: 'local',
  name: 'remote-control',
  aliases: ['bridge', 'rc'],
  description: 'Connect or disconnect Remote Control Bridge for web/mobile access',
  argumentHint: '[name | status | disconnect]',
  supportsNonInteractive: false,
  isEnabled: () => isBridgeEnabled() || Boolean(getReplBridgeHandle()),
  load: async () => ({ call: callBridgeCommand }),
}
