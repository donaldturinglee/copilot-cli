import type { QuerySource } from '../../constants/query_source.js'
import { getFeatureValueCachedMayBeStale } from '../analytics/growthbook.js'
import type { ToolUseContext } from '../../types/forward.js'
import type { Message } from '../../types/message.js'
import { isEnvTruthy } from '../../utilities/env_utils.js'
import {
  type CacheSafeParams,
  runForkedAgent,
} from '../../utilities/forked_agent.js'
import {
  createUserMessage,
  getAssistantMessageText,
} from '../../utilities/messages.js'

export const SUGGESTION_PROMPT_TEXT =
  'Predict the single most likely next short user follow-up prompt (max 12 words). Reply with ONLY the raw prompt text, or NONE if no obvious next step exists.'

export function isPromptSuggestionFeatureEnabled(): boolean {
  if (isEnvTruthy(process.env.COPILOT_CLI_PROMPT_SUGGESTION)) {
    return true
  }
  return getFeatureValueCachedMayBeStale('copilot_prompt_suggestion', false)
}

export function shouldFilterSuggestion(raw: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed) return true
  if (trimmed.toUpperCase() === 'NONE') return true
  if (trimmed.length < 2 || trimmed.length > 120) return true
  if (trimmed.includes('\n')) return true
  if (trimmed.startsWith('/')) return true
  return false
}

export async function generatePromptSuggestion(params: {
  cacheSafeParams: CacheSafeParams
  toolUseContext: ToolUseContext
  predictorOverride?: (messages: Message[]) => Promise<string | null>
}): Promise<string | null> {
  if (params.predictorOverride) {
    const raw = await params.predictorOverride(
      params.cacheSafeParams.forkContextMessages,
    )
    if (!raw || shouldFilterSuggestion(raw)) return null
    return raw.trim()
  }

  if (!isPromptSuggestionFeatureEnabled()) {
    return null
  }

  const promptMsg = createUserMessage({ content: SUGGESTION_PROMPT_TEXT })
  const res = await runForkedAgent({
    promptMessages: [promptMsg],
    cacheSafeParams: params.cacheSafeParams,
    canUseTool: async () => ({
      behavior: 'deny',
      message: 'Tools disabled during prompt suggestion',
      decisionReason: { type: 'other', reason: 'prompt_suggestion' },
    }),
    querySource: 'prompt_suggestion' as QuerySource,
    forkLabel: 'prompt_suggestion',
    maxTurns: 1,
    maxOutputTokens: 64,
    skipTranscript: true,
    skipCacheWrite: true,
  })

  for (let i = res.messages.length - 1; i >= 0; i--) {
    const msg = res.messages[i]!
    if (msg.type === 'assistant') {
      const text = getAssistantMessageText(msg)?.trim() ?? ''
      if (!shouldFilterSuggestion(text)) {
        return text
      }
    }
  }
  return null
}
