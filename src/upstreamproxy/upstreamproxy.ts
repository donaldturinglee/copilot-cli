import { randomBytes } from 'crypto'
import { readFileSync } from 'fs'
import type { AddressInfo } from 'net'
import { registerCleanup } from '../utilities/cleanup_registry.js'
import { logForDebugging } from '../utilities/debug.js'
import { isEnvTruthy } from '../utilities/env_utils.js'
import {
  getSessionIngressAuthToken,
  updateSessionIngressAuthToken,
} from '../utilities/session_ingress_auth.js'
import { getClaudeCodeUserAgent } from '../utilities/user_agent.js'
import { createConnectRelayServer } from './relay.js'

const WELL_KNOWN_TOKEN_PATHS = [
  '/run/ccr/session_token',
  '/var/run/ccr/session_token',
]

const REQUIRED_NO_PROXY = [
  'localhost',
  '127.0.0.1',
  '::1',
  '169.254.169.254',
  'metadata.google.internal',
  '.svc',
  '.cluster.local',
]

export const PR_SET_DUMPABLE = 4

export const UPSTREAM_PROXY_ENV_KEYS = [
  'HTTPS_PROXY',
  'https_proxy',
  'HTTP_PROXY',
  'http_proxy',
  'NO_PROXY',
  'no_proxy',
] as const

export type PrctlTesterFn = (option: number, arg2: number) => number

let prctlTester: PrctlTesterFn | null = null

/**
 * Injectable hook for verifying `prctl(PR_SET_DUMPABLE, 0)` invocation in tests
 * on non-Linux hosts.
 */
export function setPrctlTesterForTests(fn: PrctlTesterFn | null): void {
  prctlTester = fn
}

/**
 * Sets `prctl(PR_SET_DUMPABLE, 0)` on Linux to block same-UID processes from
 * reading the per-session proxy secret out of `/proc/<pid>/mem`.
 * Safe no-op on Windows/macOS unless a test hook is injected.
 */
export async function setNonDumpable(
  customPrctl?: PrctlTesterFn,
): Promise<boolean> {
  const hook = customPrctl ?? prctlTester
  if (hook) {
    return hook(PR_SET_DUMPABLE, 0) === 0
  }
  if (process.platform !== 'linux') {
    return false
  }
  try {
    const ffiModuleName = 'bun:ffi'
    const ffi = (await import(ffiModuleName)) as {
      dlopen: (
        lib: string,
        symbols: Record<string, { args: string[]; returns: string }>,
      ) => {
        symbols: { prctl: (opt: number, a2: number, a3: number, a4: number, a5: number) => number }
        close: () => void
      }
    }
    for (const soname of ['libc.so.6', 'libc.so']) {
      try {
        const lib = ffi.dlopen(soname, {
          prctl: {
            args: ['i32', 'u64', 'u64', 'u64', 'u64'],
            returns: 'i32',
          },
        })
        const rc = lib.symbols.prctl(PR_SET_DUMPABLE, 0, 0, 0, 0)
        lib.close()
        return rc === 0
      } catch {
        // Try next libc soname
      }
    }
  } catch {
    // Non-Bun runtime or FFI unavailable
  }
  return false
}

export function readTokenFromWellKnownPaths(
  paths: readonly string[] = WELL_KNOWN_TOKEN_PATHS,
): string | null {
  for (const p of paths) {
    try {
      const token = readFileSync(p, 'utf8').trim()
      if (token) return token
    } catch {
      // Try next path
    }
  }
  return null
}

export function wsUrlFromBase(baseUrl: string, sessionId: string): string {
  const url = new URL(baseUrl)
  if (url.protocol === 'https:') {
    url.protocol = 'wss:'
  } else if (url.protocol === 'http:') {
    url.protocol = 'ws:'
  } else if (url.protocol !== 'wss:' && url.protocol !== 'ws:') {
    throw new Error(`Unsupported ANCHOR_BASE_URL scheme: ${url.protocol}`)
  }
  const prefix = url.pathname.replace(/\/+$/, '')
  url.pathname = `${prefix}/v1/bm/cst/${encodeURIComponent(sessionId)}`
  url.search = ''
  url.hash = ''
  return url.toString()
}

export function buildNoProxy(
  existing: string | undefined,
  upstreamHost: string,
): string {
  const seen = new Set<string>()
  const out: string[] = []
  const add = (entry: string): void => {
    const trimmed = entry.trim()
    if (!trimmed) return
    const key = trimmed.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    out.push(trimmed)
  }
  if (existing) {
    for (const part of existing.split(',')) add(part)
  }
  for (const req of REQUIRED_NO_PROXY) add(req)
  add(upstreamHost)
  return out.join(',')
}

export type StartUpstreamProxyOptions = {
  wsUrl: string
  getToken: () => string | null
  orgUuid?: string
  tlsVerify?: boolean
}

export type UpstreamProxyHandle = {
  port: number
  localToken: string
  proxyUrl: string
  stop: () => Promise<void>
}

/**
 * Starts a loopback HTTP CONNECT relay forwarding to `wsUrl` with per-session
 * `Authorization: Bearer <token>` headers injected on upstream WebSocket upgrades.
 */
export async function startUpstreamProxy(
  options: StartUpstreamProxyOptions,
): Promise<UpstreamProxyHandle> {
  const localToken = randomBytes(24).toString('base64url')
  const userAgent = getClaudeCodeUserAgent()

  const getUpstreamHeaders = (): Record<string, string> => {
    const headers: Record<string, string> = { 'User-Agent': userAgent }
    const token = options.getToken()
    if (token) {
      headers['Authorization'] = `Bearer ${token}`
    }
    if (options.orgUuid) {
      headers['X-Organization-Uuid'] = options.orgUuid
    }
    return headers
  }

  const server = createConnectRelayServer({
    wsUrl: options.wsUrl,
    getUpstreamHeaders,
    localToken,
    tlsVerify: options.tlsVerify,
  })

  const port = await new Promise<number>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve((server.address() as AddressInfo).port)
    })
  })
  server.unref()

  const proxyUrl = `http://x:${localToken}@127.0.0.1:${port}`

  return {
    port,
    localToken,
    proxyUrl,
    stop: () =>
      new Promise<void>(resolve => {
        server.close(() => resolve())
      }),
  }
}

let activeStop: (() => Promise<void>) | null = null

export async function initUpstreamProxy(): Promise<void> {
  if (activeStop) return

  const isRemote =
    isEnvTruthy(process.env.COPILOT_CLI_REMOTE) ||
    isEnvTruthy(process.env.CLAUDE_CODE_REMOTE)
  if (!isRemote) return
  if (!isEnvTruthy(process.env.UPSTREAM_PROXY_ENABLED)) return

  const sessionId =
    process.env.COPILOT_CLI_REMOTE_SESSION_ID ||
    process.env.CLAUDE_CODE_REMOTE_SESSION_ID
  if (!sessionId) {
    logForDebugging(
      '[upstreamproxy] remote session ID missing; skipping upstream proxy',
    )
    return
  }

  const baseUrl =
    process.env.ANCHOR_BASE_URL || 'https://api.anthropic.com'
  let wsUrl: string
  let upstreamHost: string
  try {
    wsUrl = wsUrlFromBase(baseUrl, sessionId)
    upstreamHost = new URL(wsUrl).hostname
  } catch (err) {
    logForDebugging(`[upstreamproxy] invalid ANCHOR_BASE_URL: ${String(err)}`)
    return
  }

  if (!getSessionIngressAuthToken()) {
    const diskToken = readTokenFromWellKnownPaths()
    if (diskToken) {
      updateSessionIngressAuthToken(diskToken)
    }
  }

  await setNonDumpable()

  let handle: UpstreamProxyHandle
  try {
    handle = await startUpstreamProxy({
      wsUrl,
      getToken: () => getSessionIngressAuthToken(),
      orgUuid: process.env.ANTHROPIC_ORGANIZATION_UUID || undefined,
    })
  } catch (err) {
    logForDebugging(`[upstreamproxy] failed to start local listener: ${String(err)}`)
    return
  }

  const noProxy = buildNoProxy(
    process.env.NO_PROXY || process.env.no_proxy,
    upstreamHost,
  )

  process.env.HTTPS_PROXY = handle.proxyUrl
  process.env.https_proxy = handle.proxyUrl
  process.env.HTTP_PROXY = handle.proxyUrl
  process.env.http_proxy = handle.proxyUrl
  process.env.NO_PROXY = noProxy
  process.env.no_proxy = noProxy

  activeStop = handle.stop
  registerCleanup(async () => {
    const fn = activeStop
    activeStop = null
    if (fn) await fn()
  })

  logForDebugging(
    `[upstreamproxy] listening on 127.0.0.1:${handle.port} -> ${wsUrl}`,
  )
}
