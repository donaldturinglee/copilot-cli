import { BUILTIN_TIPS } from './tips_registry.js'
import type { TipDefinition, TipHistoryMap } from './types.js'

/**
 * Selects the least-recently-shown eligible tip whose cooldown has elapsed.
 * Never-shown tips (`lastShownSession === undefined`) take highest priority.
 */
export function selectLeastRecentlyShownTip(options: {
  currentSessionNumber: number
  history: TipHistoryMap
  tips?: readonly TipDefinition[]
}): TipDefinition | null {
  const pool = options.tips ?? BUILTIN_TIPS
  let best: TipDefinition | null = null
  let bestLastShown = Infinity

  for (const tip of pool) {
    if (tip.isRelevant && !tip.isRelevant()) continue
    const lastShown = options.history[tip.id]
    if (lastShown !== undefined) {
      const cooldown = tip.cooldownSessions ?? 3
      if (options.currentSessionNumber - lastShown < cooldown) {
        continue
      }
    }
    const score = lastShown ?? -1
    if (score < bestLastShown) {
      bestLastShown = score
      best = tip
    }
  }

  return best
}

export function recordTipShown(
  history: TipHistoryMap,
  tipId: string,
  sessionNumber: number,
): TipHistoryMap {
  return {
    ...history,
    [tipId]: sessionNumber,
  }
}
