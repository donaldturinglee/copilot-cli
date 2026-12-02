import { randomUUID } from 'crypto'
import { HybridTransport } from '../cli/transports/hybrid_transport.js'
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
import { isEnvTruthy } from '../utilities/env_utils.js'
import { errorMessage } from '../utilities/errors.js'
import { updateSessionIngressAuthToken } from '../utilities/session_ingress_auth.js'
import { jsonParse } from '../utilities/slow_operations.js'
import {
  BridgeFatalError,
  createBridgeApiClient,
  isExpiredErrorType,
  isSuppressible403,
} from './bridge_api.js'
import {
  clearBridgeDebugHandle,
  injectBridgeFault,
  registerBridgeDebugHandle,
  wrapApiForFaultInjection,
} from './bridge_debug.js'
import {
  BoundedUuidSet,
  isEligibleBridgeMessage,
  toBridgeWireEvent,
} from './bridge_messaging.js'
import {
  clearBridgePointer,
  readBridgePointer,
  writeBridgePointer,
} from './bridge_pointer.js'
import { CapacityWakeSignal } from './capacity_wake.js'
import { FlushGate } from './flush_gate.js'
import { parseInboundBridgeUserMessage } from './inbound_messages.js'
import {
  DEFAULT_POLL_CONFIG,
  type PollIntervalConfig,
} from './poll_config_defaults.js'
import {
  createV1ReplTransport,
  createV2ReplTransport,
  type ReplBridgeTransport,
} from './repl_bridge_transport.js'
import { getOrCreateTrustedDevice } from './trusted_device.js'
import type { BridgeConfig, BridgeState } from './types.js'
import {
  buildCCRv2SdkUrl,
  buildSdkUrl,
  decodeWorkSecret,
  sameSessionId,
} from './work_secret.js'

export type { BridgeState }

export type ReplBridgeHandle = {
  bridgeSessionId: string
  environmentId: string
  sessionIngressUrl: string
  writeMessages(messages: Message[]): void
  writeSdkMessages(messages: SDKMessage[]): void
  sendControlRequest(request: SDKControlRequest): void
  sendControlResponse(response: SDKControlResponse): void
  sendControlCancelRequest(requestId: string): void
  sendResult(): void
  teardown(): Promise<void>
}

export type BridgeCoreHandle = ReplBridgeHandle & {
  getSSESequenceNum(): number
}

export type BridgeCoreParams = {
  dir: string
  machineName: string
  branch: string
  gitRepoUrl: string | null
  title: string
  baseUrl: string
  sessionIngressUrl: string
  workerType: string
  getAccessToken: () => string | undefined
  createSession: (opts: {
    environmentId: string
    title: string
    gitRepoUrl: string | null
    branch: string
    signal: AbortSignal
  }) => Promise<string | null>
  archiveSession: (sessionId: string) => Promise<void>
  getCurrentTitle?: () => string
  toSDKMessages?: (messages: Message[]) => SDKMessage[]
  onAuth401?: (staleAccessToken: string) => Promise<boolean>
  getPollIntervalConfig?: () => PollIntervalConfig
  initialHistoryCap?: number
  initialMessages?: Message[]
  previouslyFlushedUUIDs?: Set<string>
  onInboundMessage?: (msg: SDKMessage) => void | Promise<void>
  onPermissionResponse?: (response: SDKControlResponse) => void
  onInterrupt?: () => void
  onSetModel?: (model: string | undefined) => void
  onSetMaxThinkingTokens?: (maxTokens: number | null) => void
  onSetPermissionMode?: (
    mode: PermissionMode,
  ) => { ok: true } | { ok: false; error: string }
  onStateChange?: (state: BridgeState, detail?: string) => void
  onUserMessage?: (text: string, sessionId: string) => boolean
  perpetual?: boolean
  initialSSESequenceNum?: number
}

function defaultToSdkMessages(
  messages: Message[],
  sessionId: string,
): SDKMessage[] {
  const out: SDKMessage[] = []
  for (const m of messages) {
    const wire = toBridgeWireEvent(m, sessionId)
    if (wire) {
      out.push(wire as unknown as SDKMessage)
    }
  }
  return out
}

export async function initBridgeCore(
  params: BridgeCoreParams,
): Promise<BridgeCoreHandle | null> {
  const {
    dir,
    machineName,
    branch,
    gitRepoUrl,
    title,
    baseUrl,
    sessionIngressUrl,
    workerType,
    getAccessToken,
    createSession,
    archiveSession,
    toSDKMessages,
    onAuth401,
    getPollIntervalConfig = () => DEFAULT_POLL_CONFIG,
    initialHistoryCap = 200,
    initialMessages,
    previouslyFlushedUUIDs,
    onInboundMessage,
    onPermissionResponse,
    onInterrupt,
    onSetModel,
    onSetMaxThinkingTokens,
    onSetPermissionMode,
    onStateChange,
    onUserMessage,
    perpetual,
    initialSSESequenceNum = 0,
  } = params

  const prior = perpetual ? readBridgePointer(dir) : null
  const macroVersion =
    (globalThis as { MACRO?: { VERSION?: string } }).MACRO?.VERSION ?? '0.1.0'

  const rawApi = createBridgeApiClient({
    baseUrl,
    getAccessToken,
    runnerVersion: macroVersion,
    onDebug: logForDebugging,
    onAuth401,
    getTrustedDeviceToken: () => getOrCreateTrustedDevice().deviceToken,
  })
  const api =
    process.env.USER_TYPE === 'ant' ? wrapApiForFaultInjection(rawApi) : rawApi

  const bridgeConfig: BridgeConfig = {
    dir,
    machineName,
    branch,
    gitRepoUrl,
    maxSessions: 1,
    spawnMode: 'single-session',
    verbose: false,
    sandbox: false,
    bridgeId: randomUUID(),
    workerType,
    environmentId: randomUUID(),
    reuseEnvironmentId: prior?.environmentId,
    apiBaseUrl: baseUrl,
    sessionIngressUrl,
  }

  let environmentId: string
  let environmentSecret: string
  try {
    const reg = await api.registerBridgeEnvironment(bridgeConfig)
    environmentId = reg.environment_id
    environmentSecret = reg.environment_secret
  } catch (err) {
    const msg = errorMessage(err)
    logForDebugging(`[bridge:repl] Environment registration failed: ${msg}`)
    onStateChange?.('failed', msg)
    return null
  }

  const abortController = new AbortController()
  const createdSessionId =
    prior?.sessionId ??
    (await createSession({
      environmentId,
      title,
      gitRepoUrl,
      branch,
      signal: abortController.signal,
    }))

  if (!createdSessionId) {
    await api.deregisterEnvironment(environmentId).catch(() => {})
    onStateChange?.('failed', 'Failed to create bridge session')
    return null
  }

  const currentSessionId = createdSessionId
  writeBridgePointer(dir, {
    environmentId,
    sessionId: currentSessionId,
    bridgeId: bridgeConfig.bridgeId,
  })

  onStateChange?.('ready')

  const recentInboundUuids = new BoundedUuidSet(2000)
  const recentPostedUuids = new BoundedUuidSet(2000)
  const flushGate = new FlushGate<Message>()
  const wakeSignal = new CapacityWakeSignal()

  let transport: ReplBridgeTransport | null = null
  const getActiveTransport = (): ReplBridgeTransport | null => transport
  let currentWorkId: string | null = null
  let currentIngressToken: string | null = null
  let lastSequenceNum = initialSSESequenceNum
  let initialFlushDone = false
  let tornDown = false
  let userTitleDone = !onUserMessage

  function convertMessages(msgs: Message[]): SDKMessage[] {
    return toSDKMessages
      ? toSDKMessages(msgs)
      : defaultToSdkMessages(msgs, currentSessionId)
  }

  function handleInboundLine(raw: string): void {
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

      if (uuid && recentPostedUuids.has(uuid)) {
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

        if (inner.subtype === 'interrupt') {
          onInterrupt?.()
        } else if (inner.subtype === 'set_model') {
          onSetModel?.(inner.model)
        } else if (inner.subtype === 'set_max_thinking_tokens') {
          onSetMaxThinkingTokens?.(inner.max_thinking_tokens)
        } else if (inner.subtype === 'set_permission_mode') {
          const res = onSetPermissionMode?.(inner.mode as PermissionMode)
          if (res && !res.ok) {
            errorText = res.error
          }
        }

        const ack: SDKControlResponse = {
          type: 'control_response',
          response: errorText
            ? { subtype: 'error', request_id: requestId, error: errorText }
            : { subtype: 'success', request_id: requestId, response: {} },
        }
        if (transport?.isConnectedStatus()) {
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

  async function flushInitialHistory(activeTransport: ReplBridgeTransport): Promise<void> {
    if (initialFlushDone) return
    const history = (initialMessages ?? []).filter(
      m =>
        isEligibleBridgeMessage(m, recentInboundUuids, recentPostedUuids) &&
        !previouslyFlushedUUIDs?.has(m.uuid),
    )
    const capped = history.slice(-initialHistoryCap)

    flushGate.start()
    try {
      if (capped.length > 0) {
        for (const m of capped) {
          recentPostedUuids.add(m.uuid)
          previouslyFlushedUUIDs?.add(m.uuid)
        }
        const sdkBatch = convertMessages(capped)
        if (sdkBatch.length > 0) {
          await activeTransport.writeBatch(sdkBatch as unknown as StdoutMessage[])
        }
      }
      const queuedLive = flushGate.end()
      if (queuedLive.length > 0) {
        for (const m of queuedLive) {
          recentPostedUuids.add(m.uuid)
          previouslyFlushedUUIDs?.add(m.uuid)
        }
        const liveBatch = convertMessages(queuedLive)
        if (liveBatch.length > 0) {
          await activeTransport.writeBatch(liveBatch as unknown as StdoutMessage[])
        }
      }
      initialFlushDone = true
    } catch (err) {
      flushGate.deactivate()
      logForDebugging(
        `[bridge:repl] Initial history flush failed: ${errorMessage(err)}`,
      )
    }
  }

  async function connectWorkTransport(
    secretToken: string,
    secretApiUrl: string,
    useCodeSessions: boolean,
  ): Promise<void> {
    if (transport) {
      lastSequenceNum = Math.max(lastSequenceNum, transport.getLastSequenceNum())
      transport.close()
      transport = null
    }

    const useV2 =
      useCodeSessions ||
      isEnvTruthy(process.env.CLAUDE_CODE_USE_CCR_V2) ||
      isEnvTruthy(process.env.COPILOT_CLI_USE_CCR_V2)

    let nextTransport: ReplBridgeTransport
    if (useV2) {
      const sessionUrl = buildCCRv2SdkUrl(
        secretApiUrl || sessionIngressUrl,
        currentSessionId,
      )
      nextTransport = await createV2ReplTransport({
        sessionUrl,
        ingressToken: secretToken,
        sessionId: currentSessionId,
        initialSequenceNum: lastSequenceNum,
        getAuthToken: () => currentIngressToken ?? secretToken,
      })
    } else {
      updateSessionIngressAuthToken(secretToken)
      const wsUrl = new URL(
        buildSdkUrl(secretApiUrl || sessionIngressUrl, currentSessionId),
      )
      const hybrid = new HybridTransport(
        wsUrl,
        { Authorization: `Bearer ${secretToken}` },
        currentSessionId,
        () => ({
          Authorization: `Bearer ${currentIngressToken ?? secretToken}`,
        }),
        { isBridge: true },
      )
      nextTransport = createV1ReplTransport(hybrid)
    }

    transport = nextTransport
    nextTransport.setOnData(handleInboundLine)
    nextTransport.setOnConnect(() => {
      if (tornDown) return
      onStateChange?.('connected')
      void flushInitialHistory(nextTransport)
    })
    nextTransport.setOnClose(() => {
      if (tornDown) return
      lastSequenceNum = Math.max(
        lastSequenceNum,
        nextTransport.getLastSequenceNum(),
      )
      if (transport === nextTransport) {
        transport = null
      }
      onStateChange?.('reconnecting')
      wakeSignal.wake()
    })
    nextTransport.connect()
  }

  const pollLoopPromise = (async (): Promise<void> => {
    let backoffMs = 2_000
    while (!abortController.signal.aborted && !tornDown) {
      const pollCfg = getPollIntervalConfig()
      const curTransport = getActiveTransport()
      if (curTransport?.isConnectedStatus() && currentWorkId && currentIngressToken) {
        try {
          await api.heartbeatWork(
            environmentId,
            currentWorkId,
            currentIngressToken,
          )
        } catch (err) {
          if (
            err instanceof BridgeFatalError &&
            (err.status === 401 || err.status === 403)
          ) {
            await api
              .reconnectSession(environmentId, currentSessionId)
              .catch(() => {})
          }
        }
        await wakeSignal.sleep(
          Math.max(500, pollCfg.poll_interval_ms_at_capacity || 10_000),
          abortController.signal,
        )
        continue
      }

      try {
        const work = await api.pollForWork(
          environmentId,
          environmentSecret,
          abortController.signal,
          pollCfg.reclaim_older_than_ms,
        )
        backoffMs = 2_000

        if (!work) {
          await wakeSignal.sleep(
            pollCfg.poll_interval_ms_not_at_capacity,
            abortController.signal,
          )
          continue
        }

        const secret = decodeWorkSecret(work.secret)
        await api.acknowledgeWork(
          environmentId,
          work.id,
          secret.session_ingress_token,
        )

        if (work.data.type === 'healthcheck') {
          await api.stopWork(environmentId, work.id, false).catch(() => {})
          continue
        }

        if (!sameSessionId(work.data.id, currentSessionId)) {
          await api.stopWork(environmentId, work.id, false).catch(() => {})
          continue
        }

        currentWorkId = work.id
        currentIngressToken = secret.session_ingress_token
        await connectWorkTransport(
          secret.session_ingress_token,
          secret.api_base_url,
          Boolean(secret.use_code_sessions),
        )
      } catch (err) {
        if (abortController.signal.aborted || tornDown) break
        if (err instanceof BridgeFatalError) {
          if (isSuppressible403(err)) {
            await wakeSignal.sleep(2_000, abortController.signal)
            continue
          }
          if (isExpiredErrorType(err.errorType) || err.status === 401 || err.status === 410) {
            onStateChange?.('failed', err.message)
            break
          }
        }
        onStateChange?.('reconnecting')
        await wakeSignal.sleep(backoffMs, abortController.signal)
        backoffMs = Math.min(backoffMs * 2, 60_000)
      }
    }
  })()

  registerBridgeDebugHandle({
    fireClose: () => {
      transport?.close()
      transport = null
      wakeSignal.wake()
    },
    forceReconnect: () => {
      void api.reconnectSession(environmentId, currentSessionId).catch(() => {})
      wakeSignal.wake()
    },
    injectFault: fault => injectBridgeFault(fault),
    wakePollLoop: () => wakeSignal.wake(),
    describe: () => `env=${environmentId} session=${currentSessionId}`,
  })

  async function teardown(): Promise<void> {
    if (tornDown) return
    tornDown = true
    clearBridgeDebugHandle()
    flushGate.drop()
    abortController.abort()
    wakeSignal.wake()

    if (transport) {
      await transport.flush().catch(() => {})
      lastSequenceNum = Math.max(lastSequenceNum, transport.getLastSequenceNum())
      transport.close()
      transport = null
    }

    await pollLoopPromise.catch(() => {})
    if (!perpetual) {
      clearBridgePointer(dir)
      await archiveSession(currentSessionId).catch(() => {})
    }
    if (currentWorkId) {
      await api.stopWork(environmentId, currentWorkId, false).catch(() => {})
    }
    await api.deregisterEnvironment(environmentId).catch(() => {})
  }

  const unregisterCleanup = registerCleanup(teardown)

  return {
    bridgeSessionId: currentSessionId,
    environmentId,
    sessionIngressUrl,

    writeMessages(messages: Message[]) {
      if (tornDown) return
      const eligible = messages.filter(m =>
        isEligibleBridgeMessage(m, recentInboundUuids, recentPostedUuids),
      )
      if (eligible.length === 0) return

      if (!userTitleDone && onUserMessage) {
        for (const m of eligible) {
          if (m.type === 'user' && typeof m.message.content === 'string') {
            if (onUserMessage(m.message.content, currentSessionId)) {
              userTitleDone = true
              break
            }
          }
        }
      }

      if (flushGate.active) {
        for (const m of eligible) {
          flushGate.enqueue(m)
        }
        return
      }

      for (const m of eligible) {
        recentPostedUuids.add(m.uuid)
        previouslyFlushedUUIDs?.add(m.uuid)
      }
      if (transport?.isConnectedStatus()) {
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
      if (transport?.isConnectedStatus()) {
        void transport.writeBatch(messages as unknown as StdoutMessage[])
      }
    },

    sendControlRequest(request: SDKControlRequest) {
      if (tornDown || !transport?.isConnectedStatus()) return
      void transport.write(request)
    },

    sendControlResponse(response: SDKControlResponse) {
      if (tornDown || !transport?.isConnectedStatus()) return
      void transport.write(response)
    },

    sendControlCancelRequest(requestId: string) {
      if (tornDown || !transport?.isConnectedStatus()) return
      void transport.write({
        type: 'control_cancel_request',
        request_id: requestId,
      })
    },

    sendResult() {
      if (tornDown || !transport?.isConnectedStatus()) return
      const resultMsg: StdoutMessage = {
        type: 'result',
        subtype: 'success',
        is_error: false,
        duration_ms: 0,
        duration_api_ms: 0,
        num_turns: 1,
        result: '',
        stop_reason: 'end_turn',
        session_id: currentSessionId,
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

    getSSESequenceNum() {
      return transport
        ? Math.max(lastSequenceNum, transport.getLastSequenceNum())
        : lastSequenceNum
    },
  }
}
