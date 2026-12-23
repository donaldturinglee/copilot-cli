import { useEffect, useRef } from 'react'
import { useNotifications } from '../../context/notifications.js'
import { useAppState } from '../../state/app_state.js'
import type { AppState } from '../../state/app_state_store.js'
import {
  getPluginErrorMessage,
  type PluginError,
} from '../../types/plugin.js'

export type PluginInstallationStatusSlice =
  AppState['plugins']['installationStatus']

export type UsePluginStatusNotificationOptions = {
  errors?: readonly PluginError[]
  installationStatus?: PluginInstallationStatusSlice
}

function isLspErrorType(err: PluginError): boolean {
  return (
    err.type === 'lsp-config-invalid' ||
    err.type === 'lsp-server-start-failed' ||
    err.type === 'lsp-server-crashed' ||
    err.type === 'lsp-request-timeout' ||
    err.type === 'lsp-request-failed'
  )
}

function getPluginErrorSignature(err: PluginError): string {
  return `${err.type}:${err.source}:${'plugin' in err && err.plugin ? err.plugin : ''}:${getPluginErrorMessage(err)}`
}

/**
 * Monitors `AppState.plugins.errors` and `AppState.plugins.installationStatus`
 * transitions (`installed` / `failed`), pushing deduplicated notifications.
 */
export function usePluginStatusNotification(
  options?: UsePluginStatusNotificationOptions,
): void {
  const { addNotification } = useNotifications()
  const pluginsSlice = useAppState(s => s.plugins)

  const seenErrorSignaturesRef = useRef<Set<string>>(new Set())
  const prevMarketplaceStatusRef = useRef<Map<string, string>>(new Map())
  const prevPluginStatusRef = useRef<Map<string, string>>(new Map())

  const hasExplicitErrors = options?.errors !== undefined
  const errors = options?.errors ?? pluginsSlice.errors
  const installationStatus =
    options?.installationStatus ?? pluginsSlice.installationStatus

  useEffect(() => {
    for (const err of errors) {
      if (!hasExplicitErrors && isLspErrorType(err)) {
        continue
      }
      const sig = getPluginErrorSignature(err)
      if (seenErrorSignaturesRef.current.has(sig)) {
        continue
      }
      seenErrorSignaturesRef.current.add(sig)
      addNotification({
        key: `plugin-error-${sig}`,
        text: `Plugin error: ${getPluginErrorMessage(err)}`,
        color: 'error',
        priority: 'medium',
        timeoutMs: 8000,
      })
    }
  }, [errors, addNotification])

  useEffect(() => {
    for (const mkt of installationStatus.marketplaces) {
      const prev = prevMarketplaceStatusRef.current.get(mkt.name)
      if (prev === mkt.status) continue
      prevMarketplaceStatusRef.current.set(mkt.name, mkt.status)

      if (mkt.status === 'installed') {
        addNotification({
          key: `marketplace-installed-${mkt.name}`,
          invalidates: [`marketplace-failed-${mkt.name}`],
          text: `Plugin marketplace "${mkt.name}" installed`,
          color: 'success',
          priority: 'low',
          timeoutMs: 5000,
        })
      } else if (mkt.status === 'failed') {
        const detail = mkt.error ? `: ${mkt.error}` : ''
        addNotification({
          key: `marketplace-failed-${mkt.name}`,
          invalidates: [`marketplace-installed-${mkt.name}`],
          text: `Marketplace "${mkt.name}" failed${detail}`,
          color: 'error',
          priority: 'high',
          timeoutMs: 8000,
        })
      }
    }

    for (const pkg of installationStatus.plugins) {
      const prev = prevPluginStatusRef.current.get(pkg.id)
      if (prev === pkg.status) continue
      prevPluginStatusRef.current.set(pkg.id, pkg.status)

      if (pkg.status === 'installed') {
        addNotification({
          key: `plugin-installed-${pkg.id}`,
          invalidates: [`plugin-failed-${pkg.id}`],
          text: `Plugin "${pkg.name}" installed`,
          color: 'success',
          priority: 'low',
          timeoutMs: 5000,
        })
      } else if (pkg.status === 'failed') {
        const detail = pkg.error ? `: ${pkg.error}` : ''
        addNotification({
          key: `plugin-failed-${pkg.id}`,
          invalidates: [`plugin-installed-${pkg.id}`],
          text: `Plugin "${pkg.name}" failed to install${detail}`,
          color: 'error',
          priority: 'high',
          timeoutMs: 8000,
        })
      }
    }
  }, [installationStatus, addNotification])
}
