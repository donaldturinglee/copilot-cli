import { useEffect, useRef } from 'react'
import { useNotifications } from '../../context/notifications.js'
import type { LspInitializationState } from '../../services/lsp/manager.js'
import type { LspServerState } from '../../services/lsp/types.js'
import { useAppState } from '../../state/app_state.js'
import { getPluginErrorMessage, type PluginError } from '../../types/plugin.js'

export type LspServerStatusSnapshot = {
  name: string
  state: LspServerState
  error?: string
  crashCount?: number
}

export type UseLspStatusNotificationOptions = {
  initialization?: {
    status: LspInitializationState
    error?: string
  }
  servers?: readonly LspServerStatusSnapshot[]
}

function isLspPluginError(err: PluginError): boolean {
  return (
    err.type === 'lsp-config-invalid' ||
    err.type === 'lsp-server-start-failed' ||
    err.type === 'lsp-server-crashed' ||
    err.type === 'lsp-request-timeout' ||
    err.type === 'lsp-request-failed'
  )
}

/**
 * Monitors LSP server initialization and runtime crash/startup errors and
 * surfaces concise, deduplicated notifications.
 */
export function useLspStatusNotification(
  options?: UseLspStatusNotificationOptions,
): void {
  const { addNotification } = useNotifications()
  const pluginErrors = useAppState(s => s.plugins.errors)

  const notifiedInitSignatureRef = useRef<string | null>(null)
  const notifiedServerErrorRef = useRef<Map<string, string>>(new Map())
  const notifiedLspPluginErrorsRef = useRef<Set<string>>(new Set())

  const notifyInitStatus = (
    status: LspInitializationState,
    errorMsg?: string,
  ): void => {
    if (status === 'failed') {
      const msg = errorMsg || 'Initialization failed'
      const signature = `failed:${msg}`
      if (notifiedInitSignatureRef.current !== signature) {
        notifiedInitSignatureRef.current = signature
        addNotification({
          key: 'lsp-initialization-failed',
          text: `LSP initialization failed: ${msg}`,
          color: 'error',
          priority: 'medium',
          timeoutMs: 8000,
        })
      }
    } else if (status === 'success') {
      notifiedInitSignatureRef.current = null
    }
  }

  const notifyServers = (servers: readonly LspServerStatusSnapshot[]): void => {
    const serverErrorMap = notifiedServerErrorRef.current
    for (const srv of servers) {
      if (srv.state === 'running') {
        serverErrorMap.delete(srv.name)
        continue
      }
      if (srv.state !== 'error') {
        continue
      }

      const reason = srv.error || 'process crashed or failed to start'
      const signature = `${srv.crashCount ?? 0}:${reason}`
      if (serverErrorMap.get(srv.name) === signature) {
        continue
      }
      serverErrorMap.set(srv.name, signature)

      addNotification({
        key: `lsp-server-error-${srv.name}`,
        text: `LSP server "${srv.name}" error: ${reason}`,
        color: 'warning',
        priority: 'medium',
        timeoutMs: 7000,
      })
    }
  }

  useEffect(() => {
    if (options?.initialization) {
      notifyInitStatus(
        options.initialization.status,
        options.initialization.error,
      )
    }
    if (options?.servers) {
      notifyServers(options.servers)
    }

    if (options?.initialization || options?.servers) {
      return
    }

    let cancelled = false
    void import('../../services/lsp/manager.js')
      .then(mod => {
        if (cancelled) return
        const liveInit = mod.getInitializationStatus()
        notifyInitStatus(liveInit.status, liveInit.error?.message)
        const liveServers = mod.getLspServerManager()?.getAllServers() ?? []
        notifyServers(
          liveServers.map(srv => ({
            name: srv.name,
            state: srv.state,
            error: srv.lastError?.message,
            crashCount: srv.crashRecoveryCount,
          })),
        )
      })
      .catch(() => {})

    return () => {
      cancelled = true
    }
  }, [options?.initialization, options?.servers, addNotification])

  useEffect(() => {
    for (const err of pluginErrors) {
      if (!isLspPluginError(err)) continue
      const msg = getPluginErrorMessage(err)
      const sig = `${err.type}:${msg}`
      if (notifiedLspPluginErrorsRef.current.has(sig)) continue
      notifiedLspPluginErrorsRef.current.add(sig)
      addNotification({
        key: `lsp-plugin-error-${sig}`,
        text: msg,
        color: 'warning',
        priority: 'medium',
        timeoutMs: 7000,
      })
    }
  }, [pluginErrors, addNotification])
}
