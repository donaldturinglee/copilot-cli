/**
 * Vendor-neutral CLI system prompt prefixes across all providers.
 */

import type { ApiProvider } from '../utilities/model/providers.js'

export const VENDOR_NEUTRAL_PREFIX =
  'You are Copilot CLI, an interactive terminal coding agent.'

export const VENDOR_NEUTRAL_AGENT_SDK_PREFIX =
  'You are Copilot CLI, a coding agent.'

export const DEFAULT_PREFIX = VENDOR_NEUTRAL_PREFIX
export const AGENT_SDK_CLAUDE_CODE_PRESET_PREFIX = VENDOR_NEUTRAL_PREFIX
export const AGENT_SDK_PREFIX = VENDOR_NEUTRAL_AGENT_SDK_PREFIX

export const CLI_SYSPROMPT_PREFIXES: ReadonlySet<string> = new Set([
  VENDOR_NEUTRAL_PREFIX,
  VENDOR_NEUTRAL_AGENT_SDK_PREFIX,
])

/**
 * Resolves the canonical vendor-neutral CLI/SDK system prompt prefix block.
 */
export function getCliSyspromptPrefix(options?: {
  isNonInteractive: boolean
  hasAppendSystemPrompt: boolean
  provider?: ApiProvider
}): string {
  if (options?.isNonInteractive && !options?.hasAppendSystemPrompt) {
    return VENDOR_NEUTRAL_AGENT_SDK_PREFIX
  }
  return VENDOR_NEUTRAL_PREFIX
}

/**
 * Proprietary billing attribution header is permanently disabled in
 * vendor-neutral Copilot CLI.
 */
export function getAttributionHeader(
  _fingerprint: string,
  _provider?: ApiProvider,
): string {
  return ''
}
