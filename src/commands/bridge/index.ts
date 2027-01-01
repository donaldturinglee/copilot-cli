import React from 'react'
import { isBridgeEnabled } from '../../bridge/bridge_enabled.js'
import {
  buildBridgeConnectUrl,
  buildBridgeSessionUrl,
  formatBridgeStatusSummary,
} from '../../bridge/bridge_status_util.js'
import { initReplBridge } from '../../bridge/init_repl_bridge.js'
import {
  getReplBridgeHandle,
  setReplBridgeHandle,
} from '../../bridge/repl_bridge_handle.js'
import { REMOTE_CONTROL_DISCONNECTED_MSG } from '../../bridge/types.js'
import { BridgeDialog } from '../../components/bridge_dialog.js'
import type { Command, LocalJsxCommandCall } from '../../types/command.js'

const callBridgeCommand: LocalJsxCommandCall = async (
  onDone,
  _context,
  args,
) => {
  const trimmed = args.trim()
  const existing = getReplBridgeHandle()

  if (trimmed === 'off' || trimmed === 'disconnect' || trimmed === 'stop') {
    if (!existing) {
      onDone('Remote Control is not currently active.')
      return null
    }
    setReplBridgeHandle(null)
    await existing.teardown()
    onDone(REMOTE_CONTROL_DISCONNECTED_MSG)
    return null
  }

  if (trimmed === 'status') {
    if (!existing) {
      onDone('Remote Control is not currently active.')
      return null
    }
    const sessionUrl = buildBridgeSessionUrl(
      existing.bridgeSessionId,
      existing.sessionIngressUrl,
    )
    const connectUrl = existing.environmentId
      ? buildBridgeConnectUrl(existing.environmentId, existing.sessionIngressUrl)
      : sessionUrl
    onDone(
      formatBridgeStatusSummary({
        connected: true,
        sessionActive: true,
        reconnecting: false,
        sessionUrl,
        connectUrl,
        environmentId: existing.environmentId || undefined,
      }),
    )
    return null
  }

  if (!trimmed) {
    return React.createElement(BridgeDialog, {
      state: existing ? 'connected' : 'disconnected',
      sessionId: existing?.bridgeSessionId,
      environmentId: existing?.environmentId || undefined,
      ingressUrl: existing?.sessionIngressUrl,
      onToggleConnect: () => {
        if (existing) {
          setReplBridgeHandle(null)
          void existing.teardown().then(() => {
            onDone(REMOTE_CONTROL_DISCONNECTED_MSG)
          })
          return
        }
        void initReplBridge({}).then(handle => {
          if (!handle) {
            onDone(
              'Unable to start Remote Control. Ensure Remote Control is configured.',
            )
            return
          }
          setReplBridgeHandle(handle)
          const sessionUrl = buildBridgeSessionUrl(
            handle.bridgeSessionId,
            handle.sessionIngressUrl,
          )
          onDone(`Remote Control active: ${sessionUrl}`)
        })
      },
      onDisconnect: () => {
        if (!existing) return
        setReplBridgeHandle(null)
        void existing.teardown().then(() => {
          onDone(REMOTE_CONTROL_DISCONNECTED_MSG)
        })
      },
      onClose: () => onDone(undefined, { display: 'skip' }),
    })
  }

  const handle = await initReplBridge({
    initialName: trimmed || undefined,
  })
  if (!handle) {
    onDone(
      'Unable to start Remote Control. Ensure Remote Control credentials are configured.',
    )
    return null
  }
  setReplBridgeHandle(handle)
  const sessionUrl = buildBridgeSessionUrl(
    handle.bridgeSessionId,
    handle.sessionIngressUrl,
  )
  onDone(`Remote Control active: ${sessionUrl}`)
  return null
}

export const bridgeCommand: Command = {
  type: 'local-jsx',
  name: 'remote-control',
  aliases: ['bridge', 'rc'],
  description:
    'Connect or disconnect Remote Control Bridge for web/mobile access',
  argumentHint: '[name | status | disconnect]',
  isEnabled: () => isBridgeEnabled() || Boolean(getReplBridgeHandle()),
  load: async () => ({ call: callBridgeCommand }),
}
