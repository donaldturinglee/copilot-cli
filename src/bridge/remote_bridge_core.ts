import { randomUUID } from 'crypto'
import type { SDKMessage } from '../entrypoints/agent_sdk_types.js'
import type {
  SDKControlRequest,
  SDKControlResponse,
  StdoutMessage,
} from '../entrypoints/sdk/control_types.js'
import type { Message } from '../types/message.js'
import type { PermissionMode } from '../types/permissions.js'
import { registerCleanup } from '../utilities/cleanup_registry.js'
import { logForDebugging } from '../utilities/debug.js'
import { errorMessage } from '../utilities/errors.js'
import { jsonParse } from '../utilities/slow_operations.js'
import {
  BoundedUuidSet,
  isEligibleBridgeMessage,
  toBridgeWireEvent,
} from './bridge_messaging.js'
import {
  createCodeSession,
  fetchRemoteCredentials,
  type RemoteCredentials,
} from './code_session_api.js'
import { archiveBridgeSession } from './create_session.js'
import { FlushGate } from './flush_gate.js'
import { parseInboundBridgeUserMessage } from './inbound_messages.js'
import {
  createTokenRefreshScheduler,
  TOKEN_REFRESH_BUFFER_MS,
} from './jwt_utils.js'
import type { BridgeState, ReplBridgeHandle } from './repl_bridge.js'
import {
  createV2ReplTransport,
  type ReplBridgeTransport,
} from './repl_bridge_transport.js'
import { getOrCreateTrustedDevice } from './trusted_device.js'
import { buildCCRv2SdkUrl } from './work_secret.js'

export type EnvLessBridgeParams = {
  baseUrl: string
  orgUUID: string
  title: string
  getAccessToken: () => string | undefined
  onAuth401?: (staleAccessToken: string) => Promise<boolean>
  toSDKMessages?: (messages: Message[]) => SDKMessage[]
  initialHistoryCap: number
  initialMessages?: Message[]
  onInboundMessage?: (msg: SDKMessage) => void | Promise<void>
  onUserMessage?: (text: string, sessionId: string) => boolean
  onPermissionResponse?: (response: SDKControlResponse) => void
  onInterrupt?: () => void
  onSetModel?: (model: string | undefined) => void
  onSetMaxThinkingTokens?: (maxTokens: number | null) => void
  onSetPermissionMode?: (
    mode: PermissionMode,
  ) => { ok: true } | { ok: false; error: string }
  onStateChange?: (state: BridgeState, detail?: string) => void
  outboundOnly?: boolean
  tags?: string[]
  httpTimeoutMs?: number
  refreshBufferMs?: number
}

function defaultToSdkMessages(
  messages: Message[],
  sessionId: string,
): SDKMessage[] {
  const out: SDKMessage[] = []
  for (const m of messages) {
    const wire = toBridgeWireEvent(m, sessionId)
    if (wire) out.push(wire as unknown as SDKMessage)
  }
  return out
}

export async function initEnvLessBridgeCore(
  params: EnvLessBridgeParams,
): Promise<ReplBridgeHandle | null> {
  const {
    baseUrl,
    title,
    getAccessToken,
    onAuth401,
    toSDKMessages,
    initialHistoryCap,
    initialMessages,
    onInboundMessage,
    onUserMessage,
    onPermissionResponse,
    onInterrupt,
    onSetModel,
    onSetMaxThinkingTokens,
    onSetPermissionMode,
    onStateChange,
    outboundOnly,
    tags,
    httpTimeoutMs = 15_000,
    refreshBufferMs = TOKEN_REFRESH_BUFFER_MS,
  } = params

  const accessToken = getAccessToken()
  if (!accessToken) {
    logForDebugging('[remote-bridge] Missing OAuth token')
    return null
  }

  const createdSessionId = await createCodeSession(
    baseUrl,
    accessToken,
    title,
    httpTimeoutMs,
    tags,
  )
  if (!createdSessionId) {
    onStateChange?.('failed', 'Session creation failed')
    return null
  }
  const sessionId = createdSessionId

  const deviceToken = getOrCreateTrustedDevice().deviceToken
  const initialCredentials = await fetchRemoteCredentials(
    sessionId,
    baseUrl,
    accessToken,
    httpTimeoutMs,
    deviceToken,
  )
  if (!initialCredentials) {
    onStateChange?.('failed', 'Remote credentials fetch failed')
    await archiveBridgeSession(sessionId, {
      baseUrl,
      getAccessToken,
      timeoutMs: httpTimeoutMs,
    }).catch(() => {})
    return null
  }

  let activeCredentials: RemoteCredentials = initialCredentials
  const sessionUrl = buildCCRv2SdkUrl(activeCredentials.api_base_url, sessionId)

  let transport: ReplBridgeTransport
  try {
    transport = await createV2ReplTransport({
      sessionUrl,
      ingressToken: activeCredentials.worker_jwt,
      sessionId,
      epoch: activeCredentials.worker_epoch,
      getAuthToken: () => activeCredentials.worker_jwt,
      outboundOnly,
    })
  } catch (err) {
    const msg = errorMessage(err)
    onStateChange?.('failed', `Transport setup failed: ${msg}`)
    await archiveBridgeSession(sessionId, {
      baseUrl,
      getAccessToken,
      timeoutMs: httpTimeoutMs,
    }).catch(() => {})
    return null
  }

  onStateChange?.('ready')

  const recentPostedUuids = new BoundedUuidSet(2000)
  const initialMessageUuids = new Set<string>()
  if (initialMessages) {
    for (const m of initialMessages) {
      initialMessageUuids.add(m.uuid)
      recentPostedUuids.add(m.uuid)
    }
  }
  const recentInboundUuids = new BoundedUuidSet(2000)
  const flushGate = new FlushGate<Message>()

  let initialFlushDone = false
  let tornDown = false
  let recoveryInFlight = false
  let userMessageDone = !onUserMessage

  function convertMessages(msgs: Message[]): SDKMessage[] {
    return toSDKMessages
      ? toSDKMessages(msgs)
      : defaultToSdkMessages(msgs, sessionId)
  }

  function handleInboundData(raw: string): void {
    for (const line of raw.split('\n')) {
      const trimmed = line.trim()
      if (!trimmed) continue
      let parsed: unknown
      try {
        parsed = jsonParse(trimmed)
      } catch {
        continue
      }
      if (!parsed || typeof parsed !== 'object') continue
      const frame = parsed as Record<string, unknown>
      const uuid = typeof frame['uuid'] === 'string' ? frame['uuid'] : undefined

      if (uuid && (recentPostedUuids.has(uuid) || initialMessageUuids.has(uuid))) {
        continue
      }

      if (frame['type'] === 'control_response') {
        onPermissionResponse?.(frame as unknown as SDKControlResponse)
        continue
      }

      if (frame['type'] === 'control_request') {
        const req = frame as unknown as SDKControlRequest
        const requestId = req.request_id
        const inner = req.request
        let errorText: string | null = null

        if (outboundOnly) {
          errorText = 'Session is outbound-only'
        } else if (inner.subtype === 'interrupt') {
          onInterrupt?.()
        } else if (inner.subtype === 'set_model') {
          onSetModel?.(inner.model)
        } else if (inner.subtype === 'set_max_thinking_tokens') {
          onSetMaxThinkingTokens?.(inner.max_thinking_tokens)
        } else if (inner.subtype === 'set_permission_mode') {
          const res = onSetPermissionMode?.(inner.mode as PermissionMode)
          if (res && !res.ok) errorText = res.error
        }

        const ack: SDKControlResponse = {
          type: 'control_response',
          response: errorText
            ? { subtype: 'error', request_id: requestId, error: errorText }
            : { subtype: 'success', request_id: requestId, response: {} },
        }
        if (transport.isConnectedStatus()) {
          void transport.write(ack)
        }
        continue
      }

      const prompt = parseInboundBridgeUserMessage(frame)
      if (prompt) {
        if (prompt.uuid) {
          if (recentInboundUuids.has(prompt.uuid)) continue
          recentInboundUuids.add(prompt.uuid)
        }
        void onInboundMessage?.(frame as unknown as SDKMessage)
      }
    }
  }

  async function flushInitialHistory(
    activeTransport: ReplBridgeTransport,
  ): Promise<void> {
    if (initialFlushDone) return
    const history = (initialMessages ?? []).slice(-initialHistoryCap)
    flushGate.start()
    try {
      if (history.length > 0) {
        const sdkBatch = convertMessages(history)
        if (sdkBatch.length > 0) {
          await activeTransport.writeBatch(sdkBatch as unknown as StdoutMessage[])
        }
      }
      const queued = flushGate.end()
      if (queued.length > 0) {
        for (const m of queued) recentPostedUuids.add(m.uuid)
        const liveBatch = convertMessages(queued)
        if (liveBatch.length > 0) {
          await activeTransport.writeBatch(liveBatch as unknown as StdoutMessage[])
        }
      }
      initialFlushDone = true
    } catch {
      flushGate.deactivate()
    }
  }

  function wireCallbacks(t: ReplBridgeTransport): void {
    t.setOnData(handleInboundData)
    t.setOnConnect(() => {
      if (tornDown) return
      onStateChange?.('connected')
      void flushInitialHistory(t)
    })
    t.setOnClose(code => {
      if (tornDown) return
      if (code === 401) {
        void recoverCredentials()
        return
      }
      onStateChange?.('reconnecting')
    })
  }

  async function rebuildTransport(fresh: RemoteCredentials): Promise<void> {
    const seqNum = transport.getLastSequenceNum()
    await transport.flush().catch(() => {})
    transport.close()
    activeCredentials = fresh

    const rebuiltUrl = buildCCRv2SdkUrl(fresh.api_base_url, sessionId)
    const next = await createV2ReplTransport({
      sessionUrl: rebuiltUrl,
      ingressToken: fresh.worker_jwt,
      sessionId,
      initialSequenceNum: seqNum,
      epoch: fresh.worker_epoch,
      getAuthToken: () => activeCredentials.worker_jwt,
      outboundOnly,
    })
    transport = next
    wireCallbacks(next)
    next.connect()
    refreshScheduler.scheduleFromExpiresIn(sessionId, fresh.expires_in)
  }

  async function recoverCredentials(): Promise<void> {
    if (recoveryInFlight || tornDown) return
    recoveryInFlight = true
    try {
      const stale = getAccessToken()
      if (onAuth401 && stale) {
        await onAuth401(stale)
      }
      const freshOauth = getAccessToken()
      if (!freshOauth) return
      const freshCreds = await fetchRemoteCredentials(
        sessionId,
        baseUrl,
        freshOauth,
        httpTimeoutMs,
        deviceToken,
      )
      if (freshCreds && !tornDown) {
        await rebuildTransport(freshCreds)
      }
    } catch (err) {
      logForDebugging(
        `[remote-bridge] Credential recovery failed: ${errorMessage(err)}`,
      )
    } finally {
      recoveryInFlight = false
    }
  }

  const refreshScheduler = createTokenRefreshScheduler({
    refreshBufferMs,
    label: 'remote-bridge',
    getAccessToken: async () => {
      const stale = getAccessToken()
      if (onAuth401 && stale) {
        await onAuth401(stale)
      }
      return getAccessToken() ?? stale
    },
    onRefresh: (sid, oauthToken) => {
      if (recoveryInFlight || tornDown) return
      recoveryInFlight = true
      void (async () => {
        try {
          const fresh = await fetchRemoteCredentials(
            sid,
            baseUrl,
            oauthToken,
            httpTimeoutMs,
            deviceToken,
          )
          if (fresh && !tornDown) {
            await rebuildTransport(fresh)
          }
        } finally {
          recoveryInFlight = false
        }
      })()
    },
  })

  wireCallbacks(transport)
  transport.connect()
  refreshScheduler.scheduleFromExpiresIn(sessionId, activeCredentials.expires_in)

  async function teardown(): Promise<void> {
    if (tornDown) return
    tornDown = true
    refreshScheduler.cancelAll()
    flushGate.drop()
    await transport.flush().catch(() => {})
    transport.close()
    await archiveBridgeSession(sessionId, {
      baseUrl,
      getAccessToken,
      timeoutMs: 1500,
    }).catch(() => {})
  }

  const unregisterCleanup = registerCleanup(teardown)

  return {
    bridgeSessionId: sessionId,
    environmentId: '',
    sessionIngressUrl: sessionUrl,

    writeMessages(messages: Message[]) {
      if (tornDown) return
      const eligible = messages.filter(m =>
        isEligibleBridgeMessage(m, recentInboundUuids, recentPostedUuids),
      )
      if (eligible.length === 0) return

      if (!userMessageDone && onUserMessage) {
        for (const m of eligible) {
          if (m.type === 'user' && typeof m.message.content === 'string') {
            if (onUserMessage(m.message.content, sessionId)) {
              userMessageDone = true
              break
            }
          }
        }
      }

      if (flushGate.active) {
        for (const m of eligible) flushGate.enqueue(m)
        return
      }

      for (const m of eligible) recentPostedUuids.add(m.uuid)
      if (transport.isConnectedStatus()) {
        const sdkMsgs = convertMessages(eligible)
        if (sdkMsgs.length > 0) {
          void transport.writeBatch(sdkMsgs as unknown as StdoutMessage[])
        }
      }
    },

    writeSdkMessages(messages: SDKMessage[]) {
      if (tornDown || messages.length === 0) return
      for (const m of messages) {
        if ('uuid' in m && typeof m.uuid === 'string') {
          recentPostedUuids.add(m.uuid)
        }
      }
      if (transport.isConnectedStatus()) {
        void transport.writeBatch(messages as unknown as StdoutMessage[])
      }
    },

    sendControlRequest(request: SDKControlRequest) {
      if (tornDown || !transport.isConnectedStatus()) return
      void transport.write(request)
    },

    sendControlResponse(response: SDKControlResponse) {
      if (tornDown || !transport.isConnectedStatus()) return
      void transport.write(response)
    },

    sendControlCancelRequest(requestId: string) {
      if (tornDown || !transport.isConnectedStatus()) return
      void transport.write({
        type: 'control_cancel_request',
        request_id: requestId,
      })
    },

    sendResult() {
      if (tornDown || !transport.isConnectedStatus()) return
      const resultMsg: StdoutMessage = {
        type: 'result',
        subtype: 'success',
        is_error: false,
        duration_ms: 0,
        duration_api_ms: 0,
        num_turns: 1,
        result: '',
        stop_reason: 'end_turn',
        session_id: sessionId,
        total_cost_usd: 0,
        usage: {
          input_tokens: 0,
          output_tokens: 0,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
        },
        modelUsage: {},
        permission_denials: [],
        uuid: randomUUID(),
      } as unknown as StdoutMessage
      void transport.write(resultMsg)
    },

    async teardown() {
      unregisterCleanup()
      await teardown()
    },
  }
}
