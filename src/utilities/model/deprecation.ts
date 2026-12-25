/**
 * Model deprecation schedule warnings per API provider.
 */

import { type ApiProvider, getApiProvider } from './providers.js'

const DEPRECATION_SCHEDULE: Record<
  string,
  Partial<Record<ApiProvider, string | null>>
> = {
  'claude-3-opus': {
    anthropic: 'January 5, 2026',
  },
  'claude-3-7-sonnet': {
    anthropic: 'February 19, 2026',
  },
  'claude-3-5-haiku': {
    anthropic: 'February 19, 2026',
  },
}

export function getModelDeprecationWarning(modelId: string): string | null {
  const lower = modelId.toLowerCase()
  const provider = getApiProvider()
  for (const [pattern, dates] of Object.entries(DEPRECATION_SCHEDULE)) {
    if (lower.includes(pattern)) {
      const date = dates[provider]
      if (date) {
        return `Model ${modelId} is deprecated (retirement date: ${date}). Consider switching to a newer model with /model.`
      }
    }
  }
  return null
}
