import { hostname } from 'os'
import { randomUUID } from 'crypto'
import { getOauthConfig } from '../constants/oauth.js'
import { detectCurrentRepository } from '../utilities/detect_repository.js'
import { findGitRoot, getBranch } from '../utilities/git.js'
import type { BridgeConfig } from './types.js'

export type BuildBridgeConfigOptions = {
  dir?: string
  machineName?: string
  maxSessions?: number
  spawnMode?: BridgeConfig['spawnMode']
  verbose?: boolean
  sandbox?: boolean
  reuseEnvironmentId?: string
  apiBaseUrl?: string
  sessionIngressUrl?: string
  debugFile?: string
  sessionTimeoutMs?: number
}

export async function buildBridgeConfig(
  options: BuildBridgeConfigOptions = {},
): Promise<BridgeConfig> {
  const dir = options.dir ?? findGitRoot(process.cwd()) ?? process.cwd()
  const branch = (await getBranch()) || 'main'
  const detectedRepo = await detectCurrentRepository()
  const gitRepoUrl = detectedRepo
    ? `https://github.com/${detectedRepo}.git`
    : null

  const oauthCfg = getOauthConfig()
  const apiBaseUrl = (
    options.apiBaseUrl ??
    process.env.COPILOT_CLI_BRIDGE_API_URL ??
    oauthCfg.BASE_API_URL
  ).replace(/\/+$/, '')

  const sessionIngressUrl = (
    options.sessionIngressUrl ??
    process.env.COPILOT_CLI_SESSION_INGRESS_URL ??
    apiBaseUrl
  ).replace(/\/+$/, '')

  return {
    dir,
    machineName: options.machineName ?? hostname(),
    branch,
    gitRepoUrl,
    maxSessions: Math.max(1, options.maxSessions ?? 4),
    spawnMode: options.spawnMode ?? 'single-session',
    verbose: options.verbose ?? false,
    sandbox: options.sandbox ?? false,
    bridgeId: `br_${randomUUID().replace(/-/g, '')}`,
    workerType: 'claude_code_bridge',
    environmentId: options.reuseEnvironmentId ?? '',
    reuseEnvironmentId: options.reuseEnvironmentId,
    apiBaseUrl,
    sessionIngressUrl,
    debugFile: options.debugFile,
    sessionTimeoutMs: options.sessionTimeoutMs,
  }
}
