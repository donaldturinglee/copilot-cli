/**
 * Server-side Advisor tool (`advisor_20260301`) configuration, block guards,
 * nested advisor iteration usage extraction, and dual-model `/advisor`
 * `consultAdvisor()` runtime helper.
 */

import { getFeatureValueCachedMayBeStale } from '../services/analytics/growthbook.js'
import { shouldIncludeFirstPartyOnlyBetas } from './betas.js'
import { isEnvTruthy } from './env_utils.js'
import { resolveAntModel } from './model/ant_models.js'
import { getCanonicalName, parseUserSpecifiedModel } from './model/model.js'
import { isModelAllowed } from './model/model_allowlist.js'
import { getInitialSettings } from './settings/settings.js'
import { sideQuery } from './side_query.js'

export interface AdvisorServerToolUseBlock {
  type: 'server_tool_use'
  id: string
  name: 'advisor'
  input?: Record<string, unknown>
}

export interface AdvisorToolResultBlock {
  type: 'advisor_tool_result'
  tool_use_id: string
  content: unknown
}

export type AdvisorBlock = AdvisorServerToolUseBlock | AdvisorToolResultBlock

export interface AdvisorIterationUsage {
  type: 'advisor_message'
  model: string
  input_tokens: number
  output_tokens: number
  cache_read_input_tokens?: number | null
  cache_creation_input_tokens?: number | null
  server_tool_use?: { web_search_requests?: number; web_fetch_requests?: number }
  speed?: 'standard' | 'fast'
}

interface AdvisorExperimentConfig {
  enabled?: boolean
  canUserConfigure?: boolean
  baseModel?: string
  advisorModel?: string
}

export const ADVISOR_TOOL_INSTRUCTIONS =
  'You have access to the advisor server tool for consulting a stronger reasoning model on difficult architecture or debugging decisions.'

export const ADVISOR_SYSTEM_PROMPT =
  'You are a senior technical advisor providing a concise, high-signal second opinion. Focus on correctness, architecture, edge cases, security risks, and actionable recommendations.'

const MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@[\]-]{0,127}$/
const DISALLOWED_ADVISOR_KEYWORDS = new Set([
  'off',
  'none',
  'null',
  'undefined',
  'disable',
  'disabled',
  'ask',
])

/**
 * Type guard identifying server-side advisor tool use or result blocks.
 */
export function isAdvisorBlock(block: unknown): block is AdvisorBlock {
  if (!block || typeof block !== 'object' || !('type' in block)) {
    return false
  }
  const record = block as { type?: unknown; name?: unknown }
  return (
    (record.type === 'server_tool_use' && record.name === 'advisor') ||
    record.type === 'advisor_tool_result'
  )
}

function getAdvisorConfig(): AdvisorExperimentConfig {
  return getFeatureValueCachedMayBeStale<AdvisorExperimentConfig>(
    'tengu_sage_compass',
    {},
  )
}

/**
 * Returns true when the server-side advisor tool is active.
 */
export function isAdvisorEnabled(): boolean {
  if (isEnvTruthy(process.env.COPILOT_CLI_DISABLE_ADVISOR_TOOL)) {
    return false
  }
  if (!shouldIncludeFirstPartyOnlyBetas()) {
    return false
  }
  return Boolean(getAdvisorConfig().enabled)
}

/**
 * Returns true if users may configure a custom advisor model.
 */
export function canUserConfigureAdvisor(): boolean {
  return isAdvisorEnabled() && Boolean(getAdvisorConfig().canUserConfigure)
}

/**
 * Returns configured experiment base/advisor model pair if active.
 */
export function getExperimentAdvisorModels(): {
  baseModel?: string
  advisorModel?: string
} {
  const cfg = getAdvisorConfig()
  return {
    baseModel: cfg.baseModel,
    advisorModel: cfg.advisorModel,
  }
}

/**
 * Returns true if `model` supports the advisor tool (Opus 4.6, Sonnet 4.6, or ant model).
 */
export function modelSupportsAdvisor(model: string): boolean {
  if (resolveAntModel(model)) {
    return true
  }
  const canonical = getCanonicalName(model)
  return canonical.includes('opus-4-6') || canonical.includes('sonnet-4-6')
}

/**
 * Returns true if `model` is a valid, policy-permitted advisor model target.
 */
export function isValidAdvisorModel(model: string): boolean {
  const trimmed = model.trim()
  if (!trimmed || trimmed.length < 2) {
    return false
  }
  if (DISALLOWED_ADVISOR_KEYWORDS.has(trimmed.toLowerCase())) {
    return false
  }
  if (!MODEL_ID_RE.test(trimmed)) {
    return false
  }
  const resolved = parseUserSpecifiedModel(trimmed)
  return isModelAllowed(resolved) && modelSupportsAdvisor(resolved)
}

/**
 * Resolves the initial advisor model setting from user settings or experiment config.
 */
export function getInitialAdvisorSetting(): string | undefined {
  if (!isAdvisorEnabled()) {
    return undefined
  }
  return getInitialSettings().advisorModel ?? getAdvisorConfig().advisorModel
}

/**
 * Extracts nested `advisor_message` iteration usage entries from an API usage payload.
 */
export function getAdvisorUsage(usage: {
  iterations?: ReadonlyArray<Record<string, unknown>>
}): AdvisorIterationUsage[] {
  if (!Array.isArray(usage.iterations)) {
    return []
  }
  const results: AdvisorIterationUsage[] = []
  for (const item of usage.iterations) {
    if (
      item &&
      typeof item === 'object' &&
      item.type === 'advisor_message' &&
      typeof item.model === 'string' &&
      typeof item.input_tokens === 'number' &&
      typeof item.output_tokens === 'number'
    ) {
      results.push(item as unknown as AdvisorIterationUsage)
    }
  }
  return results
}

/**
 * Consults `advisorModel` with `question` (and optional `contextSummary`)
 * using a single-turn `sideQuery` completion outside the primary turn loop.
 */
export async function consultAdvisor(params: {
  advisorModel: string
  question: string
  contextSummary?: string
  signal?: AbortSignal
  clientFactoryOverride?: Parameters<typeof sideQuery>[0]['clientFactoryOverride']
}): Promise<{ model: string; advice: string }> {
  if (!isValidAdvisorModel(params.advisorModel)) {
    throw new Error(`Invalid advisor model: "${params.advisorModel}"`)
  }

  const trimmedQuestion = params.question.trim()
  if (!trimmedQuestion) {
    throw new Error('Advisor question must be non-empty.')
  }

  const resolvedModel = parseUserSpecifiedModel(params.advisorModel.trim())
  const summary = params.contextSummary?.trim()
  const userContent = summary
    ? `Conversation Context:\n${summary}\n\nQuestion for Advisor:\n${trimmedQuestion}`
    : trimmedQuestion

  const response = await sideQuery({
    model: resolvedModel,
    system: ADVISOR_SYSTEM_PROMPT,
    messages: [{ role: 'user', content: userContent }],
    maxTokens: 2048,
    signal: params.signal,
    querySource: 'side_question',
    clientFactoryOverride: params.clientFactoryOverride,
  })

  const advice = response.content
    .filter(block => block.type === 'text')
    .map(block => ('text' in block && typeof block.text === 'string' ? block.text : ''))
    .join('\n')
    .trim()

  return {
    model: resolvedModel,
    advice: advice || '(No advice returned by advisor model.)',
  }
}
