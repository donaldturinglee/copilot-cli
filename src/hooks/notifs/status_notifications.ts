import { useEffect } from 'react'
import { useNotifications } from '../../context/notifications.js'
import {
  type IdeConnectionSnapshot,
  type UseIdeStatusNotificationOptions,
  useIdeStatusNotification,
} from './use_ide_status_notification.js'
import {
  type LspServerStatusSnapshot,
  type UseLspStatusNotificationOptions,
  useLspStatusNotification,
} from './use_lsp_status_notification.js'
import {
  type McpConnectivityClientSnapshot,
  type McpConnectivityClientState,
  type UseMcpConnectivityNotificationOptions,
  useMcpConnectivityNotification,
} from './use_mcp_connectivity_notification.js'
import {
  type PluginInstallationStatusSlice,
  type UsePluginStatusNotificationOptions,
  usePluginStatusNotification,
} from './use_plugin_status_notification.js'
import {
  type UseRateLimitNotificationOptions,
  useRateLimitNotification,
} from './use_rate_limit_notification.js'
import {
  buildSettingsErrorSignature,
  type UseSettingsErrorsNotificationOptions,
  useSettingsErrorsNotification,
} from './use_settings_errors_notification.js'

export {
  buildSettingsErrorSignature,
  useIdeStatusNotification,
  useLspStatusNotification,
  useMcpConnectivityNotification,
  usePluginStatusNotification,
  useRateLimitNotification,
  useSettingsErrorsNotification,
  type IdeConnectionSnapshot,
  type LspServerStatusSnapshot,
  type McpConnectivityClientSnapshot,
  type McpConnectivityClientState,
  type PluginInstallationStatusSlice,
  type UseIdeStatusNotificationOptions,
  type UseLspStatusNotificationOptions,
  type UseMcpConnectivityNotificationOptions,
  type UsePluginStatusNotificationOptions,
  type UseRateLimitNotificationOptions,
  type UseSettingsErrorsNotificationOptions,
}

export type StatusNotificationOptions = {
  invalidSettingsCount?: number
  keybindingWarningCount?: number
  mcpErrorCount?: number
}

/**
 * Surfaces startup/session status notifications into the 4-priority
 * notification queue without disrupting the active composer.
 */
export function useStatusNotifications({
  invalidSettingsCount = 0,
  keybindingWarningCount = 0,
  mcpErrorCount = 0,
}: StatusNotificationOptions): void {
  const { addNotification } = useNotifications()

  useEffect(() => {
    if (invalidSettingsCount > 0) {
      addNotification({
        key: 'settings-validation-errors',
        text: `${invalidSettingsCount} settings validation issue(s) — run /doctor`,
        color: 'warning',
        priority: 'high',
        timeoutMs: 8000,
      })
    }
  }, [invalidSettingsCount, addNotification])

  useEffect(() => {
    if (keybindingWarningCount > 0) {
      addNotification({
        key: 'keybinding-warnings',
        text: `${keybindingWarningCount} keybinding warning(s) in keybindings.json`,
        color: 'warning',
        priority: 'medium',
        timeoutMs: 6000,
      })
    }
  }, [keybindingWarningCount, addNotification])

  useEffect(() => {
    if (mcpErrorCount > 0) {
      addNotification({
        key: 'mcp-connection-errors',
        text: `${mcpErrorCount} MCP server error(s) — run /status`,
        color: 'error',
        priority: 'high',
        timeoutMs: 8000,
      })
    }
  }, [mcpErrorCount, addNotification])
}

export type SubsystemHealthNotificationOptions = {
  enabled?: boolean
  mcp?: UseMcpConnectivityNotificationOptions
  lsp?: UseLspStatusNotificationOptions
  settings?: UseSettingsErrorsNotificationOptions
  plugins?: UsePluginStatusNotificationOptions
  ide?: UseIdeStatusNotificationOptions
  rateLimit?: UseRateLimitNotificationOptions
}

/**
 * Composes all live subsystem health notification monitors (MCP, LSP, Settings,
 * Plugins, IDE bridge, and Rate Limits).
 */
export function useSubsystemHealthNotifications(
  options?: SubsystemHealthNotificationOptions,
): void {
  const enabled = options?.enabled ?? true
  useMcpConnectivityNotification(
    enabled ? options?.mcp : { clients: [] },
  )
  useLspStatusNotification(
    enabled ? options?.lsp : { servers: [] },
  )
  useSettingsErrorsNotification(
    enabled ? options?.settings : { enabled: false, errors: [] },
  )
  usePluginStatusNotification(
    enabled
      ? options?.plugins
      : { errors: [], installationStatus: { marketplaces: [], plugins: [] } },
  )
  useIdeStatusNotification(
    enabled ? options?.ide : { bridges: [] },
  )
  useRateLimitNotification(options?.rateLimit)
}
