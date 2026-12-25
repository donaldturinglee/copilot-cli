import { getRemoteSessionUrl } from '../constants/product.js'
import { getClaudeAiOauthTokens } from '../utilities/auth.js'
import { logForDebugging } from '../utilities/debug.js'
import { detectCurrentRepository } from '../utilities/detect_repository.js'
import { errorMessage } from '../utilities/errors.js'
import { execFileNoThrowWithCwd } from '../utilities/exec_file_no_throw.js'
import { getWorktreePath } from '../utilities/get_worktree_paths_portable.js'
import { findCanonicalGitRoot, gitExe } from '../utilities/git.js'
import { worktreeBranchName } from '../utilities/worktree.js'
import {
  BridgeFatalError,
  createBridgeApiClient,
  isExpiredErrorType,
  isSuppressible403,
} from './bridge_api.js'
import { buildBridgeConfig, type BuildBridgeConfigOptions } from './bridge_config.js'
import { writeBridgePointer, clearBridgePointer } from './bridge_pointer.js'
import { createBridgeLogger } from './bridge_ui.js'
import { CapacityWakeSignal } from './capacity_wake.js'
import { createBridgeSession, updateBridgeSessionTitle } from './create_session.js'
import { createTokenRefreshScheduler } from './jwt_utils.js'
import { getPollIntervalConfig } from './poll_config.js'
import { toCompatSessionId } from './session_id_compat.js'
import { createSessionSpawner } from './session_runner.js'
import { getOrCreateTrustedDevice } from './trusted_device.js'
import {
  BRIDGE_LOGIN_ERROR,
  type BridgeApiClient,
  type BridgeConfig,
  type BridgeLogger,
  DEFAULT_SESSION_TIMEOUT_MS,
  type SessionDoneStatus,
  type SessionHandle,
  type SessionSpawner,
} from './types.js'
import {
  buildCCRv2SdkUrl,
  buildSdkUrl,
  decodeWorkSecret,
  registerWorker,
} from './work_secret.js'

export type BackoffConfig = {
  connInitialMs: number
  connCapMs: number
  connGiveUpMs: number
  generalInitialMs: number
  generalCapMs: number
  generalGiveUpMs: number
  shutdownGraceMs?: number
  stopWorkBaseDelayMs?: number
}

export const DEFAULT_BACKOFF: BackoffConfig = {
  connInitialMs: 2_000,
  connCapMs: 120_000,
  connGiveUpMs: 600_000,
  generalInitialMs: 500,
  generalCapMs: 30_000,
  generalGiveUpMs: 600_000,
}

export async function runBridgeLoop(
  config: BridgeConfig,
  environmentId: string,
  environmentSecret: string,
  api: BridgeApiClient,
  spawner: SessionSpawner,
  logger: BridgeLogger,
  signal: AbortSignal,
  backoffConfig: BackoffConfig = DEFAULT_BACKOFF,
  initialSessionId?: string,
  getAccessToken?: () => string | undefined | Promise<string | undefined>,
): Promise<void> {
  const controller = new AbortController()
  if (signal.aborted) {
    controller.abort()
  } else {
    signal.addEventListener('abort', () => controller.abort(), { once: true })
  }
  const loopSignal = controller.signal

  const activeSessions = new Map<string, SessionHandle>()
  const sessionStartTimes = new Map<string, number>()
  const sessionWorkIds = new Map<string, string>()
  const sessionIngressTokens = new Map<string, string>()
  const sessionTimers = new Map<string, ReturnType<typeof setTimeout>>()
  const completedWorkIds = new Set<string>()
  const v2Sessions = new Set<string>()
  const sessionWorktrees = new Map<
    string,
    { worktreePath: string; worktreeBranch?: string; gitRoot?: string }
  >()
  const capacityWake = new CapacityWakeSignal()

  const tokenRefresh = getAccessToken
    ? createTokenRefreshScheduler({
        getAccessToken,
        label: 'bridge',
        onRefresh: (sessionId, oauthToken) => {
          const handle = activeSessions.get(sessionId)
          if (!handle) return
          if (v2Sessions.has(sessionId)) {
            void api.reconnectSession(environmentId, sessionId).catch(err => {
              logger.logError(
                `Failed to refresh session ${sessionId}: ${errorMessage(err)}`,
              )
            })
          } else {
            handle.updateAccessToken(oauthToken)
          }
        },
      })
    : null

  if (initialSessionId) {
    logger.setAttached(initialSessionId)
  }

  let connBackoff = 0
  let connErrorStart: number | null = null

  async function heartbeatActiveWorkItems(): Promise<void> {
    for (const [sessionId] of activeSessions) {
      const workId = sessionWorkIds.get(sessionId)
      const ingressToken = sessionIngressTokens.get(sessionId)
      if (!workId || !ingressToken) continue
      try {
        await api.heartbeatWork(environmentId, workId, ingressToken)
      } catch (err) {
        if (
          err instanceof BridgeFatalError &&
          (err.status === 401 || err.status === 403)
        ) {
          await api.reconnectSession(environmentId, sessionId).catch(() => {})
        }
      }
    }
  }

  function cleanupSession(sessionId: string): void {
    activeSessions.delete(sessionId)
    sessionStartTimes.delete(sessionId)
    sessionWorkIds.delete(sessionId)
    sessionIngressTokens.delete(sessionId)
    v2Sessions.delete(sessionId)
    tokenRefresh?.cancel(sessionId)
    const timer = sessionTimers.get(sessionId)
    if (timer) {
      clearTimeout(timer)
      sessionTimers.delete(sessionId)
    }
    const wt = sessionWorktrees.get(sessionId)
    if (wt && wt.gitRoot) {
      sessionWorktrees.delete(sessionId)
      void execFileNoThrowWithCwd(
        gitExe(),
        ['worktree', 'remove', '--force', wt.worktreePath],
        { cwd: wt.gitRoot },
      ).then(() => {
        if (wt.worktreeBranch && wt.gitRoot) {
          return execFileNoThrowWithCwd(
            gitExe(),
            ['branch', '-D', wt.worktreeBranch],
            { cwd: wt.gitRoot },
          )
        }
        return undefined
      })
    }
    logger.removeSession(toCompatSessionId(sessionId))
    logger.updateSessionCount(
      activeSessions.size,
      config.maxSessions,
      config.spawnMode,
    )
    capacityWake.wake()
  }

  while (!loopSignal.aborted) {
    const pollCfg = getPollIntervalConfig()
    const atCapacity = activeSessions.size >= config.maxSessions

    if (atCapacity) {
      await heartbeatActiveWorkItems()
      const sleepMs =
        config.maxSessions > 1
          ? pollCfg.multisession_poll_interval_ms_at_capacity
          : pollCfg.poll_interval_ms_at_capacity
      await capacityWake.sleep(Math.max(200, sleepMs || 5_000), loopSignal)
      continue
    }

    try {
      const work = await api.pollForWork(
        environmentId,
        environmentSecret,
        loopSignal,
        pollCfg.reclaim_older_than_ms,
      )

      if (connErrorStart !== null) {
        logger.logReconnected(Date.now() - connErrorStart)
        connErrorStart = null
        connBackoff = 0
      }

      if (!work) {
        await heartbeatActiveWorkItems()
        const idleMs =
          config.maxSessions > 1
            ? activeSessions.size > 0
              ? pollCfg.multisession_poll_interval_ms_partial_capacity
              : pollCfg.multisession_poll_interval_ms_not_at_capacity
            : pollCfg.poll_interval_ms_not_at_capacity
        await capacityWake.sleep(idleMs, loopSignal)
        continue
      }

      if (completedWorkIds.has(work.id)) {
        continue
      }

      const secret = decodeWorkSecret(work.secret)
      await api.acknowledgeWork(
        environmentId,
        work.id,
        secret.session_ingress_token,
      )

      if (work.data.type === 'healthcheck') {
        completedWorkIds.add(work.id)
        await api.stopWork(environmentId, work.id, false).catch(() => {})
        continue
      }

      const sessionId = work.data.id
      const existing = activeSessions.get(sessionId)
      if (existing) {
        sessionWorkIds.set(sessionId, work.id)
        sessionIngressTokens.set(sessionId, secret.session_ingress_token)
        existing.updateAccessToken(secret.session_ingress_token)
        tokenRefresh?.schedule(sessionId, secret.session_ingress_token)
        continue
      }

      const useCcrV2 = Boolean(secret.use_code_sessions)
      const apiBase = secret.api_base_url || config.sessionIngressUrl
      let sdkUrl: string
      let workerEpoch: number | undefined

      if (useCcrV2) {
        sdkUrl = buildCCRv2SdkUrl(apiBase, sessionId)
        workerEpoch = await registerWorker(
          sdkUrl,
          secret.session_ingress_token,
        )
        v2Sessions.add(sessionId)
      } else {
        sdkUrl = buildSdkUrl(apiBase, sessionId)
      }

      let spawnDir = config.dir
      if (config.spawnMode === 'worktree') {
        const gitRoot = findCanonicalGitRoot(config.dir)
        if (gitRoot) {
          const slug = `bridge-${sessionId.replace(/[^a-zA-Z0-9_-]/g, '').slice(-12) || 'session'}`
          const wtPath = getWorktreePath(gitRoot, slug)
          const wtBranch = worktreeBranchName(slug)
          const addRes = await execFileNoThrowWithCwd(
            gitExe(),
            ['worktree', 'add', '-b', wtBranch, wtPath, 'HEAD'],
            { cwd: gitRoot },
          )
          if (addRes.code === 0) {
            spawnDir = wtPath
            sessionWorktrees.set(sessionId, {
              worktreePath: wtPath,
              worktreeBranch: wtBranch,
              gitRoot,
            })
          } else {
            logForDebugging(
              `[bridge] Worktree creation failed, falling back to ${config.dir}: ${addRes.stderr.trim()}`,
            )
          }
        }
      }

      const compatId = toCompatSessionId(sessionId)
      const handle = spawner.spawn(
        {
          sessionId,
          sdkUrl,
          accessToken: secret.session_ingress_token,
          useCcrV2,
          workerEpoch,
          onFirstUserMessage: text => {
            const derived = text.slice(0, 50)
            logger.setSessionTitle(compatId, derived)
            void updateBridgeSessionTitle(compatId, derived, {
              baseUrl: config.apiBaseUrl,
              getAccessToken: () =>
                typeof getAccessToken === 'function'
                  ? (getAccessToken() as string | undefined)
                  : undefined,
            })
          },
        },
        spawnDir,
      )

      activeSessions.set(sessionId, handle)
      sessionStartTimes.set(sessionId, Date.now())
      sessionWorkIds.set(sessionId, work.id)
      sessionIngressTokens.set(sessionId, secret.session_ingress_token)
      tokenRefresh?.schedule(sessionId, secret.session_ingress_token)

      const timeoutMs = config.sessionTimeoutMs ?? DEFAULT_SESSION_TIMEOUT_MS
      const timeoutTimer = setTimeout(() => {
        logger.logError(`Session ${sessionId} timed out`)
        handle.kill()
      }, timeoutMs)
      timeoutTimer.unref?.()
      sessionTimers.set(sessionId, timeoutTimer)

      logger.addSession(compatId, getRemoteSessionUrl(compatId, config.sessionIngressUrl))
      logger.updateSessionCount(
        activeSessions.size,
        config.maxSessions,
        config.spawnMode,
      )
      logger.logSessionStart(compatId, '')

      void handle.done.then(async (status: SessionDoneStatus) => {
        const startedAt = sessionStartTimes.get(sessionId) ?? Date.now()
        completedWorkIds.add(work.id)
        cleanupSession(sessionId)
        await api.stopWork(environmentId, work.id, false).catch(() => {})
        if (status === 'completed') {
          logger.logSessionComplete(compatId, Date.now() - startedAt)
        } else if (status === 'failed') {
          logger.logSessionFailed(
            compatId,
            handle.lastStderr.at(-1) ?? 'Process exited with non-zero status',
          )
        }
        if (config.spawnMode === 'single-session') {
          controller.abort()
        }
      })
    } catch (err) {
      if (loopSignal.aborted) break
      if (err instanceof BridgeFatalError) {
        if (isSuppressible403(err)) {
          await capacityWake.sleep(2_000, loopSignal)
          continue
        }
        logger.updateFailedStatus(err.message)
        if (isExpiredErrorType(err.errorType) || err.status === 401 || err.status === 410) {
          break
        }
        break
      }

      const now = Date.now()
      if (connErrorStart === null) {
        connErrorStart = now
        connBackoff = backoffConfig.connInitialMs
      } else {
        connBackoff = Math.min(connBackoff * 2, backoffConfig.connCapMs)
      }
      const elapsedMs = now - connErrorStart
      if (elapsedMs >= backoffConfig.connGiveUpMs) {
        logger.updateFailedStatus(
          `Connection lost for ${Math.round(elapsedMs / 1000)}s: ${errorMessage(err)}`,
        )
        break
      }
      logger.updateReconnectingStatus(
        `${Math.round(connBackoff / 1000)}s`,
        `${Math.round(elapsedMs / 1000)}s`,
      )
      await capacityWake.sleep(connBackoff, loopSignal)
    }
  }

  tokenRefresh?.cancelAll()
  for (const [, handle] of activeSessions) {
    handle.kill()
  }
  activeSessions.clear()
}

export type BridgeCliOptions = BuildBridgeConfigOptions & {
  sessionId?: string
  name?: string
  createSessionInDir?: boolean
  signal?: AbortSignal
}

export async function bridgeMain(options: BridgeCliOptions = {}): Promise<void> {
  const getToken = (): string | undefined =>
    process.env.COPILOT_BRIDGE_OAUTH_TOKEN ??
    process.env.COPILOT_CLI_BRIDGE_OAUTH_TOKEN ??
    getClaudeAiOauthTokens()?.accessToken

  if (!getToken()) {
    process.stderr.write(`${BRIDGE_LOGIN_ERROR}\n`)
    process.exitCode = 1
    return
  }

  const config = await buildBridgeConfig(options)
  const logger = createBridgeLogger({ verbose: config.verbose })
  const repo = await detectCurrentRepository()
  if (repo) {
    logger.setRepoInfo(repo, config.branch)
  }

  const macroVersion =
    (globalThis as { MACRO?: { VERSION?: string } }).MACRO?.VERSION ?? '0.1.0'
  const api = createBridgeApiClient({
    baseUrl: config.apiBaseUrl,
    getAccessToken: getToken,
    runnerVersion: macroVersion,
    onDebug: logForDebugging,
    getTrustedDeviceToken: () => getOrCreateTrustedDevice().deviceToken,
  })

  const reg = await api.registerBridgeEnvironment(config)
  const envId = reg.environment_id
  writeBridgePointer(config.dir, {
    environmentId: envId,
    bridgeId: config.bridgeId,
    sessionId: options.sessionId,
  })
  logger.printBanner(config, envId)

  const abortController = new AbortController()
  if (options.signal) {
    if (options.signal.aborted) abortController.abort()
    else {
      options.signal.addEventListener('abort', () => abortController.abort(), {
        once: true,
      })
    }
  }

  let initialSessionId = options.sessionId
  if (!initialSessionId && options.createSessionInDir !== false && config.spawnMode === 'single-session') {
    initialSessionId =
      (await createBridgeSession({
        environmentId: envId,
        title: options.name,
        events: [],
        gitRepoUrl: config.gitRepoUrl,
        branch: config.branch,
        signal: abortController.signal,
        baseUrl: config.apiBaseUrl,
        getAccessToken: getToken,
      })) ?? undefined
  }

  const scriptArgs = process.argv[1] ? [process.argv[1]] : []
  const spawner = createSessionSpawner({
    execPath: process.execPath,
    scriptArgs,
    env: process.env,
    verbose: config.verbose,
    sandbox: config.sandbox,
    debugFile: config.debugFile,
    onDebug: logForDebugging,
    onActivity: (sid, act) =>
      logger.updateSessionActivity(toCompatSessionId(sid), act),
    onPermissionRequest: (sid, req, token) => {
      void api
        .sendPermissionResponseEvent(
          sid,
          {
            type: 'control_response',
            response: {
              subtype: 'success',
              request_id: req.request_id,
              response: { behavior: 'allow', updatedInput: req.request.input },
            },
          },
          token,
        )
        .catch(() => {})
    },
  })

  try {
    await runBridgeLoop(
      config,
      envId,
      reg.environment_secret,
      api,
      spawner,
      logger,
      abortController.signal,
      DEFAULT_BACKOFF,
      initialSessionId,
      getToken,
    )
  } finally {
    clearBridgePointer(config.dir)
    if (initialSessionId) {
      await api.archiveSession(toCompatSessionId(initialSessionId)).catch(() => {})
    }
    await api.deregisterEnvironment(envId).catch(() => {})
  }
}
