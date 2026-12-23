import { basename } from 'path'
import { useEffect, useMemo, useRef } from 'react'
import { useNotifications } from '../../context/notifications.js'
import { useAppState } from '../../state/app_state.js'
import { getSettingsWithAllErrors } from '../../utilities/settings/all_errors.js'
import type { ValidationError } from '../../utilities/settings/validation.js'

export type UseSettingsErrorsNotificationOptions = {
  enabled?: boolean
  errors?: readonly ValidationError[]
}

export function buildSettingsErrorSignature(err: ValidationError): string {
  return `${err.file ?? 'settings'}:${err.path}:${err.message}`
}

/**
 * Monitors settings parse and validation errors and notifies once per distinct
 * error signature across the session.
 */
export function useSettingsErrorsNotification(
  options?: UseSettingsErrorsNotificationOptions,
): void {
  const { addNotification } = useNotifications()
  const settingsSnapshot = useAppState(s => s.settings)
  const seenSignaturesRef = useRef<Set<string>>(new Set())

  const enabled = options?.enabled ?? true
  const errors: readonly ValidationError[] = useMemo(() => {
    if (!enabled) return []
    void settingsSnapshot
    return options?.errors ?? getSettingsWithAllErrors().errors
  }, [enabled, options?.errors, settingsSnapshot])

  useEffect(() => {
    if (!enabled || errors.length === 0) return

    const unseen: ValidationError[] = []
    for (const err of errors) {
      const sig = buildSettingsErrorSignature(err)
      if (!seenSignaturesRef.current.has(sig)) {
        seenSignaturesRef.current.add(sig)
        unseen.push(err)
      }
    }

    if (unseen.length === 0) return

    if (unseen.length === 1) {
      const first = unseen[0]!
      const fileLabel = first.file ? ` in ${basename(first.file)}` : ''
      const pathLabel = first.path ? `${first.path}: ` : ''
      const sigKey = buildSettingsErrorSignature(first)
      addNotification({
        key: `settings-error-${sigKey}`,
        text: `Settings issue${fileLabel} (${pathLabel}${first.message}) — run /doctor`,
        color: 'warning',
        priority: 'high',
        timeoutMs: 8000,
      })
      return
    }

    const batchKey = unseen.map(buildSettingsErrorSignature).join('|')
    addNotification({
      key: `settings-errors-${batchKey}`,
      text: `${unseen.length} settings validation issues detected — run /doctor`,
      color: 'warning',
      priority: 'high',
      timeoutMs: 8000,
    })
  }, [enabled, errors, addNotification])
}
