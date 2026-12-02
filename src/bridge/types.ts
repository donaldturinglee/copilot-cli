export const DEFAULT_SESSION_TIMEOUT_MS = 24 * 60 * 60 * 1000

export const BRIDGE_LOGIN_INSTRUCTION =
  'Remote Control requires an active OAuth session. Please run `/login` to sign in.'

export const BRIDGE_LOGIN_ERROR =
  'Error: You must be logged in to use Remote Control.\n\n' +
  BRIDGE_LOGIN_INSTRUCTION

export const REMOTE_CONTROL_DISCONNECTED_MSG = 'Remote Control disconnected.'

export type SpawnMode = 'single-session' | 'worktree' | 'same-dir'

export type BridgeWorkerType =
  | 'claude_code'
  | 'claude_code_assistant'
  | 'claude_code_bridge'

export type BridgeConfig = {
  dir: string
  machineName: string
  branch: string
  gitRepoUrl: string | null
  maxSessions: number
  spawnMode: SpawnMode
  verbose: boolean
  sandbox: boolean
  bridgeId: string
  workerType: string
  environmentId: string
  reuseEnvironmentId?: string
  apiBaseUrl: string
  sessionIngressUrl: string
  debugFile?: string
  sessionTimeoutMs?: number
}

export type WorkData = {
  type: 'session' | 'healthcheck'
  id: string
}

export type WorkResponse = {
  id: string
  type?: 'work'
  environment_id: string
  state: string
  data: WorkData
  secret: string
  created_at: string
}

export type McpHeaderSource = {
  server_name: string
  headers: Record<string, string>
}

export type WorkSecret = {
  version: number
  session_ingress_token: string
  api_base_url: string
  sources: Array<
    | McpHeaderSource
    | {
        type: string
        git_info?: { type: string; repo: string; ref?: string; token?: string }
      }
  >
  auth: unknown[]
  claude_code_args?: Record<string, string> | null
  mcp_config?: unknown | null
  environment_variables?: Record<string, string> | null
  use_code_sessions?: boolean
}

export type SessionStatus = 'starting' | 'running' | 'completed' | 'failed'

export type BridgeSession = {
  id: string
  workId: string
  startedAt: number
  status: SessionStatus
  worktreePath?: string
  exitCode?: number | null
  lastActivityAt: number
}

export type BridgeState = 'ready' | 'connected' | 'reconnecting' | 'failed'

export type BridgeStatusInfo = {
  state: BridgeState
  sessionId?: string
  sessionUrl?: string
  connectUrl?: string
  environmentId?: string
  error?: string
  activeSessions: number
  maxSessions: number
}

export type BridgeStatusCallback = (status: BridgeStatusInfo) => void

export type BridgeTokenRefreshInfo = {
  sessionId: string
  accessToken: string
}

export type SessionDoneStatus = 'completed' | 'failed' | 'interrupted'

export type ActivityType = 'tool_start' | 'text' | 'result' | 'error'
export type SessionActivityType = ActivityType

export type ActivityEntry = {
  type: ActivityType
  summary: string
  timestamp: number
}

export type SessionActivity = ActivityEntry

export type PermissionResponseEvent = {
  type: 'control_response'
  response: {
    subtype: 'success'
    request_id: string
    response: Record<string, unknown>
  }
}

export type BridgeApiClient = {
  registerBridgeEnvironment(config: BridgeConfig): Promise<{
    environment_id: string
    environment_secret: string
  }>
  pollForWork(
    environmentId: string,
    environmentSecret: string,
    signal?: AbortSignal,
    reclaimOlderThanMs?: number,
  ): Promise<WorkResponse | null>
  acknowledgeWork(
    environmentId: string,
    workId: string,
    sessionToken: string,
  ): Promise<void>
  stopWork(environmentId: string, workId: string, force: boolean): Promise<void>
  deregisterEnvironment(environmentId: string): Promise<void>
  sendPermissionResponseEvent(
    sessionId: string,
    event: PermissionResponseEvent,
    sessionToken: string,
  ): Promise<void>
  archiveSession(sessionId: string): Promise<void>
  reconnectSession(environmentId: string, sessionId: string): Promise<void>
  heartbeatWork(
    environmentId: string,
    workId: string,
    sessionToken: string,
  ): Promise<{ lease_extended: boolean; state: string }>
}

export type SessionHandle = {
  sessionId: string
  done: Promise<SessionDoneStatus>
  kill: () => void
  forceKill: () => void
  writeStdin: (line: string) => void
  updateAccessToken: (token: string) => void
  accessToken: string
  activities: SessionActivity[]
  lastStderr: string[]
  currentActivity: SessionActivity | null
}

export type SessionSpawnOpts = {
  sessionId: string
  sdkUrl: string
  accessToken: string
  useCcrV2?: boolean
  workerEpoch?: number
  onFirstUserMessage?: (text: string) => void
}

export type SessionSpawner = {
  spawn(opts: SessionSpawnOpts, dir: string): SessionHandle
}

export type BridgeLogger = {
  printBanner(config: BridgeConfig, environmentId: string): void
  logSessionStart(sessionId: string, prompt: string): void
  logSessionComplete(sessionId: string, durationMs: number): void
  logSessionFailed(sessionId: string, error: string): void
  logStatus(message: string): void
  logVerbose(message: string): void
  logError(message: string): void
  logReconnected(disconnectedMs: number): void
  updateIdleStatus(): void
  updateReconnectingStatus(delayStr: string, elapsedStr: string): void
  updateSessionStatus(
    sessionId: string,
    elapsed: string,
    activity: SessionActivity,
    trail: string[],
  ): void
  clearStatus(): void
  setRepoInfo(repoName: string, branch: string): void
  setDebugLogPath(path: string): void
  setAttached(sessionId: string): void
  updateFailedStatus(error: string): void
  toggleQr(): void
  updateSessionCount(active: number, max: number, mode: SpawnMode): void
  setSpawnModeDisplay(mode: 'same-dir' | 'worktree' | null): void
  addSession(sessionId: string, url: string): void
  updateSessionActivity(sessionId: string, activity: SessionActivity): void
  setSessionTitle(sessionId: string, title: string): void
  removeSession(sessionId: string): void
  refreshDisplay(): void
}
