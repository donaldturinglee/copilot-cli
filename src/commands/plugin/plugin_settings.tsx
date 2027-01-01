/**
 * 4-tab interactive `/plugin` management TUI (Discover, Installed, Marketplaces,
 * Errors, plus inline Validate, `.zip` archive installation, outdated version
 * indicators & batch updates, live `installationStatus` banner, and orphan cleanup).
 */

import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Select } from '../../components/custom_select/select.js'
import { Dialog } from '../../components/design_system/dialog.js'
import { ThemedText } from '../../components/design_system/themed_text.js'
import { TextInput } from '../../components/text_input.js'
import { FIGURES, REFRESH_ARROW } from '../../constants/figures.js'
import { Box } from '../../ink/components/box.js'
import { useInput } from '../../ink/hooks/use_input.js'
import {
  autoupdatePluginsCli,
  cleanOrphanedPluginsCli,
  installPluginArchiveCli,
} from '../../services/plugins/plugin_cli_commands.js'
import {
  disablePluginOp,
  enablePluginOp,
  installPluginOp,
  uninstallPluginOp,
  updatePluginOp,
} from '../../services/plugins/plugin_operations.js'
import { useAppState, useSetAppState } from '../../state/app_state.js'
import { getPluginErrorMessage } from '../../types/plugin.js'
import { getCwd } from '../../utilities/cwd.js'
import {
  addMarketplace,
  listAllMarketplaces,
  removeMarketplace,
  updateMarketplaces,
} from '../../utilities/plugins/marketplace_manager.js'
import { parseMarketplaceInput } from '../../utilities/plugins/parse_marketplace_input.js'
import {
  findOutdatedPlugins,
  type OutdatedPluginInfo,
} from '../../utilities/plugins/plugin_versioning.js'
import { refreshActivePlugins } from '../../utilities/plugins/refresh.js'
import { validateManifest } from '../../utilities/plugins/validate_plugin.js'
import { parsePluginArgs } from './parse_args.js'
import type { PluginSettingsProps } from './types.js'

type TabName = 'Discover' | 'Installed' | 'Marketplaces' | 'Errors'
const TABS: readonly TabName[] = [
  'Discover',
  'Installed',
  'Marketplaces',
  'Errors',
]

/**
 * Interactive `/plugin` settings dialog with Tab navigation across Discover,
 * Installed, Marketplaces, and Errors.
 */
export function PluginSettings({
  onComplete,
  args,
  showMcpRedirectMessage,
}: PluginSettingsProps): React.ReactNode {
  const initialView = useMemo(() => parsePluginArgs(args), [args])
  const pluginsState = useAppState(s => s.plugins)
  const setAppState = useSetAppState()

  const initialTab: TabName =
    initialView.type === 'manage-plugins'
      ? 'Installed'
      : initialView.type === 'manage-marketplaces' ||
          initialView.type === 'add-marketplace'
        ? 'Marketplaces'
        : 'Discover'

  const [activeTab, setActiveTab] = useState<TabName>(initialTab)
  const [addingMarketplace, setAddingMarketplace] = useState(
    initialView.type === 'add-marketplace',
  )
  const [marketplaceInput, setMarketplaceInput] = useState(
    initialView.type === 'add-marketplace'
      ? (initialView.initialValue ?? '')
      : '',
  )
  const [installingZip, setInstallingZip] = useState(false)
  const [zipInput, setZipInput] = useState('')
  const [editingDiscoverFilter, setEditingDiscoverFilter] = useState(false)
  const [discoverFilter, setDiscoverFilter] = useState(
    initialView.type === 'discover-plugins' && initialView.targetPlugin
      ? initialView.targetPlugin
      : '',
  )
  const [selectedInstalledId, setSelectedInstalledId] = useState<string | null>(
    () => {
      if (initialView.type === 'manage-plugins' && initialView.targetPlugin) {
        const needle = initialView.targetPlugin.toLowerCase()
        const all = [...pluginsState.enabled, ...pluginsState.disabled]
        const found = all.find(
          p =>
            p.source.toLowerCase() === needle ||
            p.source.toLowerCase().startsWith(`${needle}@`),
        )
        return found?.source ?? null
      }
      return null
    },
  )
  const [confirmingRemoveMp, setConfirmingRemoveMp] = useState<string | null>(
    null,
  )
  const [statusMessage, setStatusMessage] = useState<string | null>(null)
  const ranInitialActionRef = useRef(false)

  useEffect(() => {
    if (ranInitialActionRef.current) return
    if (
      initialView.type !== 'manage-plugins' ||
      !initialView.action ||
      !initialView.targetPlugin
    ) {
      return
    }
    ranInitialActionRef.current = true
    const needle = initialView.targetPlugin.toLowerCase()
    const all = [...pluginsState.enabled, ...pluginsState.disabled]
    const found = all.find(
      p =>
        p.source.toLowerCase() === needle ||
        p.source.toLowerCase().startsWith(`${needle}@`),
    )
    const targetId = found?.source ?? initialView.targetPlugin
    const act = initialView.action
    const opPromise =
      act === 'enable'
        ? enablePluginOp(targetId).then(() => `Enabled plugin ${targetId}.`)
        : act === 'disable'
          ? disablePluginOp({ rawSpec: targetId }).then(
              () => `Disabled plugin ${targetId}.`,
            )
          : uninstallPluginOp(targetId).then(
              () => `Uninstalled plugin ${targetId}.`,
            )
    void opPromise
      .then(msg => refreshActivePlugins(setAppState).then(() => msg))
      .then(msg => {
        setSelectedInstalledId(null)
        setStatusMessage(msg)
      })
      .catch(err => {
        setStatusMessage(err instanceof Error ? err.message : String(err))
      })
  }, [initialView, pluginsState.disabled, pluginsState.enabled, setAppState])

  const isTextPromptOpen =
    addingMarketplace || installingZip || editingDiscoverFilter

  useInput((_ch, key, event) => {
    if (isTextPromptOpen) {
      if (key.escape) {
        setAddingMarketplace(false)
        setInstallingZip(false)
        setEditingDiscoverFilter(false)
        event.stopImmediatePropagation()
      }
      return
    }
    if (confirmingRemoveMp !== null && key.escape) {
      setConfirmingRemoveMp(null)
      event.stopImmediatePropagation()
      return
    }
    if (selectedInstalledId !== null && key.escape) {
      setSelectedInstalledId(null)
      event.stopImmediatePropagation()
      return
    }
    if (key.tab || key.leftArrow || key.rightArrow) {
      const idx = TABS.indexOf(activeTab)
      const goBack = key.leftArrow || (key.tab && key.shift)
      const nextIdx = goBack
        ? (idx - 1 + TABS.length) % TABS.length
        : (idx + 1) % TABS.length
      setSelectedInstalledId(null)
      setConfirmingRemoveMp(null)
      setActiveTab(TABS[nextIdx]!)
      event.stopImmediatePropagation()
    }
  })

  if (initialView.type === 'help') {
    return (
      <Dialog
        title="Plugin Commands (/plugin help)"
        dismissOnEnter={true}
        onCancel={() => onComplete()}
      >
        <Box flexDirection="column">
          <ThemedText>/plugin — Open interactive plugin manager</ThemedText>
          <ThemedText>/plugin discover [query] — Search marketplace plugins</ThemedText>
          <ThemedText>/plugin installed — Manage installed plugins</ThemedText>
          <ThemedText>/plugin enable &lt;id&gt; — Enable an installed plugin</ThemedText>
          <ThemedText>/plugin disable &lt;id&gt; — Disable an installed plugin</ThemedText>
          <ThemedText>/plugin uninstall &lt;id&gt; — Uninstall a plugin</ThemedText>
          <ThemedText>/plugin marketplace add &lt;src&gt; — Add a plugin marketplace</ThemedText>
          <ThemedText>/plugin validate [path] — Validate plugin manifest</ThemedText>
        </Box>
      </Dialog>
    )
  }

  if (initialView.type === 'validate') {
    const report = validateManifest(initialView.path || getCwd())
    return (
      <Dialog
        title="Validate Plugin Manifest"
        subtitle={report.path}
        dismissOnEnter={true}
        onCancel={() => onComplete()}
      >
        <Box flexDirection="column" gap={1}>
          {report.valid ? (
            <ThemedText color="success">
              {FIGURES.tick} Valid {report.kind}{' '}
              {report.name ? `"${report.name}"` : ''}
            </ThemedText>
          ) : (
            report.errors.map((err, i) => (
              <ThemedText key={i} color="error">
                {FIGURES.cross} {err}
              </ThemedText>
            ))
          )}
        </Box>
      </Dialog>
    )
  }

  const marketplaces = listAllMarketplaces()
  const availablePlugins = marketplaces.flatMap(mp =>
    (mp.manifest?.plugins ?? []).map(entry => ({
      id: `${entry.name}@${mp.name}`,
      name: entry.name,
      marketplace: mp.name,
      version: entry.version,
      description: entry.description ?? '',
    })),
  )

  const normalizedFilter = discoverFilter.trim().toLowerCase()
  const filteredAvailablePlugins = normalizedFilter
    ? availablePlugins.filter(
        item =>
          item.id.toLowerCase().includes(normalizedFilter) ||
          item.description.toLowerCase().includes(normalizedFilter),
      )
    : availablePlugins

  const outdatedList = findOutdatedPlugins({ bypassSnapshot: true })
  const outdatedByPluginId = new Map<string, OutdatedPluginInfo>(
    outdatedList.map(item => [item.pluginId, item]),
  )

  const installedItems = [
    ...pluginsState.enabled.map(p => ({ plugin: p, enabled: true })),
    ...pluginsState.disabled.map(p => ({ plugin: p, enabled: false })),
  ]

  const activeMarketplaceOps =
    pluginsState.installationStatus.marketplaces.filter(
      m => m.status === 'pending' || m.status === 'installing',
    )
  const activePluginOps = pluginsState.installationStatus.plugins.filter(
    p => p.status === 'pending' || p.status === 'installing',
  )
  const hasActiveBackgroundOps =
    activeMarketplaceOps.length > 0 || activePluginOps.length > 0
  const activeBannerEntries = [
    ...activeMarketplaceOps.map(m => `${m.name} (${m.status})`),
    ...activePluginOps.map(p => `${p.id} (${p.status})`),
  ]

  const selectedInstalledItem = selectedInstalledId
    ? installedItems.find(item => item.plugin.source === selectedInstalledId) ??
      null
    : null
  const selectedOutdatedInfo = selectedInstalledId
    ? outdatedByPluginId.get(selectedInstalledId)
    : undefined

  const tabBar = TABS.map(tab =>
    tab === activeTab ? `[${tab}]` : ` ${tab} `,
  ).join(' · ')

  return (
    <Dialog
      title="Plugins & Marketplaces"
      subtitle={`${tabBar} (Tab to switch)`}
      onCancel={
        isTextPromptOpen ||
        selectedInstalledId !== null ||
        confirmingRemoveMp !== null
          ? undefined
          : () => onComplete(statusMessage ?? undefined)
      }
    >
      <Box flexDirection="column" gap={1}>
        {showMcpRedirectMessage ? (
          <ThemedText dimColor>
            Tip: Manage standalone MCP servers with /mcp, or browse bundled
            plugins below.
          </ThemedText>
        ) : null}

        {hasActiveBackgroundOps ? (
          <ThemedText color="warning">
            {REFRESH_ARROW} Installing/updating in background:{' '}
            {activeBannerEntries.join(', ')}
          </ThemedText>
        ) : null}

        {statusMessage ? (
          <ThemedText color="suggestion">{statusMessage}</ThemedText>
        ) : null}

        {activeTab === 'Discover' ? (
          installingZip ? (
            <Box flexDirection="column" gap={1}>
              <ThemedText bold>
                Enter plugin .zip file path or https:// URL:
              </ThemedText>
              <TextInput
                value={zipInput}
                onChange={setZipInput}
                onSubmit={raw => {
                  const trimmed = raw.trim()
                  if (!trimmed) {
                    setInstallingZip(false)
                    return
                  }
                  void installPluginArchiveCli(trimmed, { scope: 'user' })
                    .then(res =>
                      refreshActivePlugins(setAppState).then(() => res),
                    )
                    .then(res => {
                      setInstallingZip(false)
                      setZipInput('')
                      setStatusMessage(
                        `Installed ${res.pluginId} (v${res.version}) from archive.`,
                      )
                    })
                    .catch(err => {
                      setStatusMessage(
                        `Archive install failed: ${err instanceof Error ? err.message : String(err)}`,
                      )
                    })
                }}
              />
            </Box>
          ) : editingDiscoverFilter ? (
            <Box flexDirection="column" gap={1}>
              <ThemedText bold>
                Filter marketplace plugins by name or description:
              </ThemedText>
              <TextInput
                value={discoverFilter}
                onChange={setDiscoverFilter}
                onSubmit={() => {
                  setEditingDiscoverFilter(false)
                }}
              />
            </Box>
          ) : (
            <Box flexDirection="column" gap={1}>
              {availablePlugins.length === 0 ? (
                <ThemedText dimColor>
                  No marketplace plugins available yet. Switch to Marketplaces
                  (Tab) to add a marketplace, or install from a .zip archive.
                </ThemedText>
              ) : null}
              <Select
                options={[
                  {
                    label: '+ Install from .zip path/URL…',
                    value: '__install_zip__',
                  },
                  ...(availablePlugins.length > 0
                    ? [
                        {
                          label: discoverFilter
                            ? `${FIGURES.pointerSmall} Filter plugins ("${discoverFilter}")…`
                            : `${FIGURES.pointerSmall} Filter/search plugins…`,
                          value: '__filter__',
                        },
                        ...(discoverFilter
                          ? [
                              {
                                label: '× Clear search filter',
                                value: '__clear_filter__',
                              },
                            ]
                          : []),
                      ]
                    : []),
                  ...filteredAvailablePlugins.map(item => ({
                    label: `${item.id}${item.version ? ` (v${item.version})` : ''}${item.description ? ` — ${item.description}` : ''}`,
                    value: `install:${item.id}`,
                  })),
                ]}
                onChange={choice => {
                  if (choice === '__install_zip__') {
                    setInstallingZip(true)
                  } else if (choice === '__filter__') {
                    setEditingDiscoverFilter(true)
                  } else if (choice === '__clear_filter__') {
                    setDiscoverFilter('')
                  } else if (choice.startsWith('install:')) {
                    const selectedId = choice.slice('install:'.length)
                    void installPluginOp(selectedId, 'user')
                      .then(() => refreshActivePlugins(setAppState))
                      .then(() => {
                        onComplete(
                          `Installed and activated plugin ${selectedId}.`,
                        )
                      })
                      .catch(err => {
                        setStatusMessage(
                          `Install failed: ${err instanceof Error ? err.message : String(err)}`,
                        )
                      })
                  }
                }}
                onCancel={() => onComplete(statusMessage ?? undefined)}
              />
            </Box>
          )
        ) : null}

        {activeTab === 'Installed' ? (
          installedItems.length === 0 ? (
            <ThemedText dimColor>No plugins installed.</ThemedText>
          ) : selectedInstalledItem ? (
            <Box flexDirection="column" gap={1}>
              <ThemedText bold>
                Manage {selectedInstalledItem.plugin.source}
                {selectedOutdatedInfo
                  ? ` (v${selectedOutdatedInfo.currentVersion} -> v${selectedOutdatedInfo.latestVersion} update available)`
                  : selectedInstalledItem.plugin.manifest.version
                    ? ` (v${selectedInstalledItem.plugin.manifest.version})`
                    : ''}
              </ThemedText>
              <Select
                options={[
                  {
                    label: `Toggle Enable/Disable (${selectedInstalledItem.enabled ? 'currently enabled -> disable' : 'currently disabled -> enable'})`,
                    value: `toggle:${selectedInstalledItem.plugin.source}`,
                  },
                  {
                    label: selectedOutdatedInfo
                      ? `Update (${selectedOutdatedInfo.currentVersion} -> ${selectedOutdatedInfo.latestVersion})`
                      : 'Update',
                    value: `update:${selectedInstalledItem.plugin.source}`,
                  },
                  {
                    label: 'Uninstall',
                    value: `uninstall:${selectedInstalledItem.plugin.source}`,
                  },
                  {
                    label: `${FIGURES.arrowLeft} Back to installed plugins`,
                    value: '__back__',
                  },
                ]}
                onChange={choice => {
                  if (choice === '__back__') {
                    setSelectedInstalledId(null)
                    return
                  }
                  const sepIdx = choice.indexOf(':')
                  const action = choice.slice(0, sepIdx)
                  const targetId = choice.slice(sepIdx + 1)

                  if (action === 'toggle') {
                    const op = selectedInstalledItem.enabled
                      ? disablePluginOp({ rawSpec: targetId }).then(
                          () => 'Disabled',
                        )
                      : enablePluginOp(targetId).then(() => 'Enabled')
                    void op
                      .then(verb =>
                        refreshActivePlugins(setAppState).then(() => verb),
                      )
                      .then(verb => {
                        setSelectedInstalledId(null)
                        setStatusMessage(`${verb} plugin ${targetId}.`)
                      })
                      .catch(err => {
                        setStatusMessage(
                          err instanceof Error ? err.message : String(err),
                        )
                      })
                  } else if (action === 'update') {
                    void updatePluginOp(targetId)
                      .then(res =>
                        refreshActivePlugins(setAppState).then(() => res),
                      )
                      .then(res => {
                        setSelectedInstalledId(null)
                        setStatusMessage(
                          `Updated plugin ${res.pluginId} to v${res.version}.`,
                        )
                      })
                      .catch(err => {
                        setStatusMessage(
                          err instanceof Error ? err.message : String(err),
                        )
                      })
                  } else if (action === 'uninstall') {
                    void uninstallPluginOp(targetId)
                      .then(() => refreshActivePlugins(setAppState))
                      .then(() => {
                        setSelectedInstalledId(null)
                        setStatusMessage(`Uninstalled plugin ${targetId}.`)
                      })
                      .catch(err => {
                        setStatusMessage(
                          err instanceof Error ? err.message : String(err),
                        )
                      })
                  }
                }}
                onCancel={() => setSelectedInstalledId(null)}
              />
            </Box>
          ) : (
            <Select
              options={[
                ...(outdatedList.length > 0
                  ? [
                      {
                        label: `${REFRESH_ARROW} Update all outdated plugins (${outdatedList.length})`,
                        value: '__update_all_outdated__',
                      },
                    ]
                  : []),
                ...installedItems.map(({ plugin, enabled }) => {
                  const outdated = outdatedByPluginId.get(plugin.source)
                  const versionBadge = outdated
                    ? ` (v${outdated.currentVersion} -> v${outdated.latestVersion} update available)`
                    : plugin.manifest.version
                      ? ` (v${plugin.manifest.version})`
                      : ''
                  return {
                    label: `${enabled ? FIGURES.tick : '○'} ${plugin.source}${versionBadge} — ${enabled ? 'enabled' : 'disabled'}`,
                    value: `select:${plugin.source}`,
                  }
                }),
              ]}
              onChange={choice => {
                if (choice === '__update_all_outdated__') {
                  void autoupdatePluginsCli()
                    .then(res =>
                      refreshActivePlugins(setAppState).then(() => res),
                    )
                    .then(res => {
                      setStatusMessage(
                        `Updated ${res.updated.length} outdated plugin(s).`,
                      )
                    })
                    .catch(err => {
                      setStatusMessage(
                        err instanceof Error ? err.message : String(err),
                      )
                    })
                } else if (choice.startsWith('select:')) {
                  setSelectedInstalledId(choice.slice('select:'.length))
                }
              }}
              onCancel={() => onComplete(statusMessage ?? undefined)}
            />
          )
        ) : null}

        {activeTab === 'Marketplaces' ? (
          addingMarketplace ? (
            <Box flexDirection="column" gap={1}>
              <ThemedText bold>
                Enter marketplace source (directory, URL, or GitHub owner/repo):
              </ThemedText>
              <TextInput
                value={marketplaceInput}
                onChange={setMarketplaceInput}
                onSubmit={raw => {
                  try {
                    const parsed = parseMarketplaceInput(raw)
                    void addMarketplace(parsed)
                      .then(added => {
                        setAddingMarketplace(false)
                        setMarketplaceInput('')
                        setStatusMessage(
                          `Added marketplace "${added.name}" (${added.manifest.plugins.length} plugin(s)).`,
                        )
                      })
                      .catch(err => {
                        setStatusMessage(
                          err instanceof Error ? err.message : String(err),
                        )
                      })
                  } catch (err) {
                    setStatusMessage(
                      err instanceof Error ? err.message : String(err),
                    )
                  }
                }}
              />
            </Box>
          ) : confirmingRemoveMp !== null ? (
            <Box flexDirection="column" gap={1}>
              <ThemedText color="warning" bold>
                Remove marketplace &quot;{confirmingRemoveMp}&quot;?
              </ThemedText>
              <Select<'confirm' | 'cancel'>
                options={[
                  { label: 'Cancel, keep marketplace', value: 'cancel' },
                  {
                    label: `Yes, remove "${confirmingRemoveMp}"`,
                    value: 'confirm',
                  },
                ]}
                onChange={choice => {
                  if (choice === 'confirm') {
                    removeMarketplace(confirmingRemoveMp)
                    setStatusMessage(
                      `Removed marketplace "${confirmingRemoveMp}".`,
                    )
                  }
                  setConfirmingRemoveMp(null)
                }}
                onCancel={() => setConfirmingRemoveMp(null)}
              />
            </Box>
          ) : (
            <Select
              options={[
                { label: '+ Add marketplace…', value: '__add__' },
                {
                  label: `${REFRESH_ARROW} Update all marketplaces`,
                  value: '__update_all__',
                },
                {
                  label: `${FIGURES.pointerSmall} Clean orphaned plugin cache`,
                  value: '__clean_orphans__',
                },
                ...marketplaces.map(mp => ({
                  label: `Remove ${mp.name} (${mp.manifest?.plugins.length ?? 0} plugins)…`,
                  value: `rm:${mp.name}`,
                })),
              ]}
              onChange={choice => {
                if (choice === '__add__') {
                  setAddingMarketplace(true)
                } else if (choice === '__update_all__') {
                  void updateMarketplaces()
                    .then(updated => {
                      setStatusMessage(
                        `Updated ${updated.length} marketplace(s).`,
                      )
                    })
                    .catch(err => {
                      setStatusMessage(
                        err instanceof Error ? err.message : String(err),
                      )
                    })
                } else if (choice === '__clean_orphans__') {
                  void cleanOrphanedPluginsCli()
                    .then(res => {
                      setStatusMessage(
                        `Cleaned ${res.removedPaths.length} orphaned plugin director${res.removedPaths.length === 1 ? 'y' : 'ies'} (${res.freedBytes} bytes freed).`,
                      )
                    })
                    .catch(err => {
                      setStatusMessage(
                        err instanceof Error ? err.message : String(err),
                      )
                    })
                } else if (choice.startsWith('rm:')) {
                  const mpName = choice.slice(3)
                  setConfirmingRemoveMp(mpName)
                }
              }}
              onCancel={() => onComplete(statusMessage ?? undefined)}
            />
          )
        ) : null}

        {activeTab === 'Errors' ? (
          pluginsState.errors.length === 0 ? (
            <ThemedText color="success">
              {FIGURES.tick} No plugin errors.
            </ThemedText>
          ) : (
            <Box flexDirection="column">
              {pluginsState.errors.map((err, idx) => (
                <ThemedText key={idx} color="error">
                  {FIGURES.cross} [{err.source}] {getPluginErrorMessage(err)}
                </ThemedText>
              ))}
            </Box>
          )
        ) : null}
      </Box>
    </Dialog>
  )
}
