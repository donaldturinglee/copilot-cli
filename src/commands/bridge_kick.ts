import {
  getBridgeDebugHandle,
  injectBridgeFault,
} from '../bridge/bridge_debug.js'
import type { Command, LocalCommandResult } from '../types/command.js'

async function callBridgeKick(args: string): Promise<LocalCommandResult> {
  const handle = getBridgeDebugHandle()
  if (!handle) {
    return {
      type: 'text',
      value: 'No active Bridge debug handle registered.',
    }
  }

  const parts = args.trim().split(/\s+/).filter(Boolean)
  const sub = parts[0] ?? 'status'

  switch (sub) {
    case 'close': {
      const code = Number(parts[1] ?? '1006') || 1006
      handle.fireClose(code)
      return { type: 'text', value: `Triggered transport close (${code}).` }
    }
    case 'reconnect':
      handle.forceReconnect()
      return { type: 'text', value: 'Triggered forced bridge reconnect.' }
    case 'wake':
      handle.wakePollLoop()
      return { type: 'text', value: 'Woke bridge poll loop.' }
    case 'poll-404':
      injectBridgeFault({
        method: 'pollForWork',
        kind: 'fatal',
        status: 404,
        errorType: 'not_found_error',
        count: 1,
      })
      handle.wakePollLoop()
      return { type: 'text', value: 'Injected fatal 404 on next pollForWork.' }
    default:
      return { type: 'text', value: `Bridge debug: ${handle.describe()}` }
  }
}

export const bridgeKickCommand: Command = {
  type: 'local',
  name: 'bridge-kick',
  description: 'Inject recovery/reconnect faults into an active Remote Control Bridge',
  isHidden: true,
  supportsNonInteractive: false,
  isEnabled: () => process.env.USER_TYPE === 'ant',
  load: async () => ({ call: callBridgeKick }),
}
