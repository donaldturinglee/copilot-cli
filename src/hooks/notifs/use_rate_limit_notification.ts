import { useEffect, useRef } from 'react'
import { useNotifications } from '../../context/notifications.js'
import { useClaudeAiLimits } from '../../services/claude_ai_limits_hook.js'
import {
  type ClaudeAiLimits,
  getRateLimitMessage,
  getUsingOverageText,
} from '../../services/rate_limit_messages.js'

export type UseRateLimitNotificationOptions = {
  limits?: ClaudeAiLimits
  fallbackModel?: string | null
  activeModel?: string | null
}

/**
 * Monitors rate-limit warning thresholds, overage transitions, and fallback
 * model activation, surfacing clean deduplicated notifications.
 */
export function useRateLimitNotification(
  options?: UseRateLimitNotificationOptions,
): void {
  const { addNotification } = useNotifications()
  const liveLimits = useClaudeAiLimits()
  const limits = options?.limits ?? liveLimits
  const fallbackModel = options?.fallbackModel ?? null
  const activeModel = options?.activeModel ?? undefined

  const seenLimitSignaturesRef = useRef<Set<string>>(new Set())
  const notifiedOverageRef = useRef(false)
  const notifiedFallbackRef = useRef<string | null>(null)

  useEffect(() => {
    if (limits.status === 'allowed' && !limits.isUsingOverage) {
      seenLimitSignaturesRef.current.clear()
      notifiedOverageRef.current = false
      return
    }

    if (limits.isUsingOverage) {
      if (!notifiedOverageRef.current) {
        notifiedOverageRef.current = true
        const overageText = getUsingOverageText(limits)
        if (overageText) {
          addNotification({
            key: 'rate-limit-using-overage',
            text: overageText,
            color: 'warning',
            priority: 'medium',
            timeoutMs: 8000,
          })
        }
      }
    } else {
      notifiedOverageRef.current = false
    }

    const banner = getRateLimitMessage(limits, activeModel)
    if (banner) {
      const thresholdBucket =
        limits.surpassedThreshold ??
        (limits.utilization !== undefined
          ? Math.floor(limits.utilization * 20) * 5
          : 'none')
      const sig = `${limits.status}:${limits.rateLimitType ?? 'default'}:${thresholdBucket}:${banner.severity}`
      if (!seenLimitSignaturesRef.current.has(sig)) {
        seenLimitSignaturesRef.current.add(sig)
        addNotification({
          key: `rate-limit-${sig}`,
          text: banner.message,
          color: banner.severity === 'error' ? 'error' : 'warning',
          priority: banner.severity === 'error' ? 'high' : 'medium',
          timeoutMs: 9000,
        })
      }
    }
  }, [limits, activeModel, addNotification])

  useEffect(() => {
    if (fallbackModel) {
      if (notifiedFallbackRef.current !== fallbackModel) {
        notifiedFallbackRef.current = fallbackModel
        addNotification({
          key: `rate-limit-fallback-${fallbackModel}`,
          text: `Rate limit reached — switched to fallback model (${fallbackModel})`,
          color: 'warning',
          priority: 'high',
          timeoutMs: 8000,
        })
      }
      return
    }

    if (
      limits.status === 'rejected' &&
      limits.unifiedRateLimitFallbackAvailable
    ) {
      const fallbackSig = `unified-fallback:${limits.rateLimitType ?? 'default'}`
      if (notifiedFallbackRef.current !== fallbackSig) {
        notifiedFallbackRef.current = fallbackSig
        addNotification({
          key: 'rate-limit-fallback-available',
          text: 'Quota limit reached — fallback model available via /model',
          color: 'warning',
          priority: 'high',
          timeoutMs: 8000,
        })
      }
      return
    }

    if (limits.status === 'allowed') {
      notifiedFallbackRef.current = null
    }
  }, [
    fallbackModel,
    limits.status,
    limits.unifiedRateLimitFallbackAvailable,
    limits.rateLimitType,
    addNotification,
  ])
}
