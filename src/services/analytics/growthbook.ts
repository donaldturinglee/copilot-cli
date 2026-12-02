import axios, { type AxiosInstance } from 'axios'
import { mkdirSync, readFileSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import type { GitHubActionsMetadata } from '../../types/forward.js'
import { getClaudeConfigHomeDir } from '../../utilities/env_utils.js'
import { safeParseJson } from '../../utilities/json.js'
import { logError } from '../../utilities/log.js'
import { createSignal } from '../../utilities/signal.js'

export type GrowthBookUserAttributes = {
  id: string
  sessionId: string
  deviceId: string
  platform: 'win32' | 'darwin' | 'linux'
  apiBaseUrlHost?: string
  organizationUuid?: string
  accountUuid?: string
  userType?: string
  subscriptionType?: string
  rateLimitTier?: string
  firstTokenTime?: number
  email?: string
  appVersion?: string
  github?: GitHubActionsMetadata
}

type GrowthBookRefreshListener = () => void | Promise<void>

type DiskGrowthBookCache = {
  fetchedAt: number
  features: Record<string, unknown>
}

const refreshed = createSignal()
const localFeatureValues = new Map<string, unknown>()
const remoteFeatureValues = new Map<string, unknown>()
let diskCacheLoaded = false
let envOverrides: Record<string, unknown> | null = null
let envOverridesParsed = false
let periodicRefreshTimer: ReturnType<typeof setInterval> | null = null

function getGrowthBookCachePath(): string {
  return join(getClaudeConfigHomeDir(), 'growthbook-cache.json')
}

function ensureDiskCacheLoaded(): void {
  if (diskCacheLoaded) return
  diskCacheLoaded = true
  try {
    const raw = readFileSync(getGrowthBookCachePath(), 'utf8')
    const parsed = safeParseJson(raw, false) as Partial<DiskGrowthBookCache> | null
    if (parsed && parsed.features && typeof parsed.features === 'object') {
      for (const [k, v] of Object.entries(parsed.features)) {
        remoteFeatureValues.set(k, v)
      }
    }
  } catch {
    // No disk cache yet
  }
}

function saveDiskCache(features: Record<string, unknown>): void {
  const filePath = getGrowthBookCachePath()
  try {
    mkdirSync(dirname(filePath), { recursive: true })
    const payload: DiskGrowthBookCache = {
      fetchedAt: Date.now(),
      features,
    }
    writeFileSync(filePath, JSON.stringify(payload, null, 2) + '\n', 'utf8')
  } catch {
    // Non-fatal
  }
}

function callSafe(listener: GrowthBookRefreshListener): void {
  try {
    void Promise.resolve(listener()).catch(error => {
      logError(error)
    })
  } catch (error) {
    logError(error)
  }
}

function getEnvOverrides(): Record<string, unknown> | null {
  if (!envOverridesParsed) {
    envOverridesParsed = true
    const raw = process.env.COPILOT_FEATURE_OVERRIDES
    if (raw) {
      try {
        envOverrides = JSON.parse(raw) as Record<string, unknown>
      } catch {
        logError(new Error(`Failed to parse COPILOT_FEATURE_OVERRIDES: ${raw}`))
      }
    }
  }
  return envOverrides
}

export function onGrowthBookRefresh(
  listener: GrowthBookRefreshListener,
): () => void {
  let subscribed = true
  const unsubscribe = refreshed.subscribe(() => callSafe(listener))
  if (localFeatureValues.size > 0 || remoteFeatureValues.size > 0) {
    queueMicrotask(() => {
      if (
        subscribed &&
        (localFeatureValues.size > 0 || remoteFeatureValues.size > 0)
      ) {
        callSafe(listener)
      }
    })
  }
  return () => {
    subscribed = false
    unsubscribe()
  }
}

export function hasGrowthBookEnvOverride(featureName: string): boolean {
  const overrides = getEnvOverrides()
  return overrides !== null && featureName in overrides
}

export function getAllGrowthBookFeatures(): Record<string, unknown> {
  ensureDiskCacheLoaded()
  return {
    ...Object.fromEntries(remoteFeatureValues),
    ...Object.fromEntries(localFeatureValues),
  }
}

export function getGrowthBookConfigOverrides(): Record<string, unknown> {
  return Object.fromEntries(localFeatureValues)
}

export function setGrowthBookConfigOverride(
  featureName: string,
  value: unknown,
): void {
  if (value === undefined) {
    localFeatureValues.delete(featureName)
  } else {
    localFeatureValues.set(featureName, value)
  }
  refreshed.emit()
}

export function clearGrowthBookConfigOverrides(): void {
  localFeatureValues.clear()
  refreshed.emit()
}

export function getApiBaseUrlHost(): string | undefined {
  const baseUrl = process.env.ANTHROPIC_BASE_URL
  if (!baseUrl) return undefined
  try {
    const host = new URL(baseUrl).host
    if (host === 'api.anthropic.com') return undefined
    return host
  } catch {
    return undefined
  }
}

export async function initializeGrowthBook(options?: {
  endpoint?: string
  httpClient?: AxiosInstance
}): Promise<null> {
  ensureDiskCacheLoaded()
  if (options?.endpoint || process.env.COPILOT_CLI_GROWTHBOOK_URL) {
    await refreshGrowthBookFeatures(options)
  }
  return null
}

export function getFeatureValueCachedMayBeStale<Value>(
  featureName: string,
  defaultValue: Value,
): Value {
  const overrides = getEnvOverrides()
  if (overrides && featureName in overrides) {
    return overrides[featureName] as Value
  }
  if (localFeatureValues.has(featureName)) {
    return localFeatureValues.get(featureName) as Value
  }
  ensureDiskCacheLoaded()
  if (remoteFeatureValues.has(featureName)) {
    return remoteFeatureValues.get(featureName) as Value
  }
  return defaultValue
}

export async function getFeatureValueDeprecated<Value>(
  featureName: string,
  defaultValue: Value,
): Promise<Value> {
  return getFeatureValueCachedMayBeStale(featureName, defaultValue)
}

export function getFeatureValueCachedWithRefresh<Value>(
  featureName: string,
  defaultValue: Value,
  _refreshIntervalMs: number,
): Value {
  return getFeatureValueCachedMayBeStale(featureName, defaultValue)
}

export function checkStatsigFeatureGateCachedMayBeStale(
  gateName: string,
): boolean {
  return Boolean(getFeatureValueCachedMayBeStale(gateName, false))
}

export async function checkSecurityRestrictionGate(
  gateName: string,
): Promise<boolean> {
  return Boolean(getFeatureValueCachedMayBeStale(gateName, false))
}

export async function checkGateCachedOrBlocking(
  gateName: string,
): Promise<boolean> {
  return Boolean(getFeatureValueCachedMayBeStale(gateName, false))
}

export function refreshGrowthBookAfterAuthChange(): void {
  refreshed.emit()
}

export async function refreshGrowthBookFeatures(options?: {
  endpoint?: string
  httpClient?: AxiosInstance
}): Promise<boolean> {
  const endpoint =
    options?.endpoint ?? process.env.COPILOT_CLI_GROWTHBOOK_URL ?? ''
  if (!endpoint) return false

  try {
    const resp = await (options?.httpClient ?? axios).get<{
      features?: Record<string, { defaultValue?: unknown } | unknown>
    }>(endpoint, {
      timeout: 5_000,
      validateStatus: s => s < 500,
    })
    if (resp.status !== 200 || !resp.data?.features) {
      return false
    }
    const normalized: Record<string, unknown> = {}
    remoteFeatureValues.clear()
    for (const [key, raw] of Object.entries(resp.data.features)) {
      const val =
        raw &&
        typeof raw === 'object' &&
        !Array.isArray(raw) &&
        'defaultValue' in raw
          ? (raw as { defaultValue?: unknown }).defaultValue
          : raw
      remoteFeatureValues.set(key, val)
      normalized[key] = val
    }
    diskCacheLoaded = true
    saveDiskCache(normalized)
    refreshed.emit()
    return true
  } catch {
    return false
  }
}

export function setupPeriodicGrowthBookRefresh(
  intervalMs: number = 30 * 60 * 1000,
  options?: { endpoint?: string; httpClient?: AxiosInstance },
): void {
  stopPeriodicGrowthBookRefresh()
  periodicRefreshTimer = setInterval(() => {
    void refreshGrowthBookFeatures(options)
  }, intervalMs)
  periodicRefreshTimer.unref?.()
}

export function stopPeriodicGrowthBookRefresh(): void {
  if (periodicRefreshTimer) {
    clearInterval(periodicRefreshTimer)
    periodicRefreshTimer = null
  }
}

export function resetGrowthBook(): void {
  stopPeriodicGrowthBookRefresh()
  localFeatureValues.clear()
  remoteFeatureValues.clear()
  diskCacheLoaded = false
  envOverrides = null
  envOverridesParsed = false
}

export async function getDynamicConfigBlocksOnInit<Value>(
  configName: string,
  defaultValue: Value,
): Promise<Value> {
  return getFeatureValueCachedMayBeStale(configName, defaultValue)
}

export function getDynamicConfigCachedMayBeStale<Value>(
  configName: string,
  defaultValue: Value,
): Value {
  return getFeatureValueCachedMayBeStale(configName, defaultValue)
}
