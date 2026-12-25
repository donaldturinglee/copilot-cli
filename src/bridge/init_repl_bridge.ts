import { hostname } from 'os'
import { getOriginalCwd, getSessionId } from '../bootstrap/state.js'
import type { SDKMessage } from '../entrypoints/agent_sdk_types.js'
import type { SDKControlResponse } from '../entrypoints/sdk/control_types.js'
import { resolveOrganizationUuid } from '../services/api/session_ingress.js'
import type { Message } from '../types/message.js'
import type { PermissionMode } from '../types/permissions.js'
import {
  checkAndRefreshOauthTokenIfNeeded,
  getClaudeAiOauthTokens,
  handleOauth401Error,
} from '../utilities/auth.js'
import { logForDebugging } from '../utilities/debug.js'
import { getBranch, getRemoteUrl } from '../utilities/git.js'
import { buildBridgeConfig } from './bridge_config.js'
import { isBridgeEnabled, isBridgePolicyAllowed } from './bridge_enabled.js'
import {
  archiveBridgeSession,
  createBridgeSession,
  updateBridgeSessionTitle,
} from './create_session.js'
import { getEnvLessBridgeConfig } from './env_less_bridge_config.js'
import { getPollIntervalConfig } from './poll_config.js'
import { initEnvLessBridgeCore } from './remote_bridge_core.js'
import { initBridgeCore, type ReplBridgeHandle } from './repl_bridge.js'
import type { BridgeState } from './types.js'

export type InitBridgeOptions = {
  onInboundMessage?: (msg: SDKMessage) => void | Promise<void>
  onPermissionResponse?: (response: SDKControlResponse) => void
  onInterrupt?: () => void
  onSetModel?: (model: string | undefined) => void
  onSetMaxThinkingTokens?: (maxTokens: number | null) => void
  onSetPermissionMode?: (
    mode: PermissionMode,
  ) => { ok: true } | { ok: false; error: string }
  onStateChange?: (state: BridgeState, detail?: string) => void
  initialMessages?: Message[]
  initialName?: string
  getMessages?: () => Message[]
  previouslyFlushedUUIDs?: Set<string>
  perpetual?: boolean
  outboundOnly?: boolean
  tags?: string[]
  baseUrl?: string
  getAccessToken?: () => string | undefined
}

function getDefaultBridgeAccessToken(): string | undefined {
  return (
    process.env.COPILOT_BRIDGE_OAUTH_TOKEN ??
    process.env.COPILOT_CLI_BRIDGE_OAUTH_TOKEN ??
    getClaudeAiOauthTokens()?.accessToken
  )
}

function deriveInitialTitle(
  initialName?: string,
  initialMessages?: Message[],
): string {
  if (initialName?.trim()) return initialName.trim().slice(0, 50)
  if (initialMessages) {
    for (let i = initialMessages.length - 1; i >= 0; i--) {
      const m = initialMessages[i]!
      if (m.type !== 'user' || m.isMeta || m.isVirtual) continue
      const content = m.message.content
      const text =
        typeof content === 'string'
          ? content.trim()
          : Array.isArray(content)
            ? content
                .map(b =>
                  typeof b === 'object' &&
                  b !== null &&
                  'text' in b &&
                  typeof (b as { text?: unknown }).text === 'string'
                    ? (b as { text: string }).text
                    : '',
                )
                .join(' ')
                .trim()
            : ''
      if (text) {
        return text.length > 50 ? `${text.slice(0, 49)}…` : text
      }
    }
  }
  const sid = getSessionId()
  return `remote-control-${sid ? sid.slice(0, 8) : 'session'}`
}

export async function initReplBridge(
  options: InitBridgeOptions = {},
): Promise<ReplBridgeHandle | null> {
  const {
    onInboundMessage,
    onPermissionResponse,
    onInterrupt,
    onSetModel,
    onSetMaxThinkingTokens,
    onSetPermissionMode,
    onStateChange,
    initialMessages,
    initialName,
    previouslyFlushedUUIDs,
    perpetual,
    outboundOnly,
    tags,
  } = options

  if (!isBridgeEnabled() && !options.getAccessToken) {
    logForDebugging('[bridge:repl] Skipping: bridge is disabled')
    return null
  }

  const policy = isBridgePolicyAllowed()
  if (!policy.allowed) {
    onStateChange?.('failed', policy.reason ?? 'Disabled by policy')
    return null
  }

  const getAccessToken = options.getAccessToken ?? getDefaultBridgeAccessToken
  if (!options.getAccessToken) {
    await checkAndRefreshOauthTokenIfNeeded()
  }
  if (!getAccessToken()) {
    onStateChange?.('failed', '/login')
    return null
  }

  const orgUuid = resolveOrganizationUuid()
  if (!orgUuid) {
    onStateChange?.('failed', '/login')
    return null
  }

  const bridgeCfg = await buildBridgeConfig({
    dir: getOriginalCwd(),
    apiBaseUrl: options.baseUrl,
  })
  const baseUrl = options.baseUrl ?? bridgeCfg.apiBaseUrl
  const title = deriveInitialTitle(initialName, initialMessages)

  let userMsgCount = 0
  const hasExplicit = Boolean(initialName?.trim())
  const onUserMessage = (text: string, bridgeSessionId: string): boolean => {
    if (hasExplicit) return true
    userMsgCount += 1
    if (userMsgCount === 1 || userMsgCount === 3) {
      const derived = text.trim().slice(0, 50)
      if (derived) {
        void updateBridgeSessionTitle(bridgeSessionId, derived, {
          baseUrl,
          getAccessToken,
        })
      }
    }
    return userMsgCount >= 3
  }

  const envLessCfg = getEnvLessBridgeConfig()
  if (envLessCfg.enabled && !perpetual) {
    return initEnvLessBridgeCore({
      baseUrl,
      orgUUID: orgUuid,
      title,
      getAccessToken,
      onAuth401: handleOauth401Error,
      initialHistoryCap: 200,
      initialMessages,
      onInboundMessage,
      onUserMessage,
      onPermissionResponse,
      onInterrupt,
      onSetModel,
      onSetMaxThinkingTokens,
      onSetPermissionMode,
      onStateChange,
      outboundOnly: outboundOnly ?? envLessCfg.outboundOnlyDefault,
      tags,
    })
  }

  const branch = (await getBranch()) || bridgeCfg.branch
  const gitRepoUrl = (await getRemoteUrl()) ?? bridgeCfg.gitRepoUrl

  return initBridgeCore({
    dir: getOriginalCwd(),
    machineName: hostname(),
    branch,
    gitRepoUrl,
    title,
    baseUrl,
    sessionIngressUrl: bridgeCfg.sessionIngressUrl,
    workerType: 'claude_code',
    getAccessToken,
    createSession: opts =>
      createBridgeSession({
        ...opts,
        events: [],
        baseUrl,
        getAccessToken,
      }),
    archiveSession: sid =>
      archiveBridgeSession(sid, {
        baseUrl,
        getAccessToken,
        timeoutMs: 1500,
      }).catch(() => {}),
    onAuth401: handleOauth401Error,
    getPollIntervalConfig,
    initialHistoryCap: 200,
    initialMessages,
    previouslyFlushedUUIDs,
    onInboundMessage,
    onUserMessage,
    onPermissionResponse,
    onInterrupt,
    onSetModel,
    onSetMaxThinkingTokens,
    onSetPermissionMode,
    onStateChange,
    perpetual,
  })
}
