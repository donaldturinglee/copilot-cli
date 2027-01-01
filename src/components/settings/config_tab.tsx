import figures from 'figures'
import React, { useCallback, useEffect, useMemo, useState } from 'react'
import {
  applyProviderSwitch,
  getProviderDefinition,
  normalizeProviderName,
  ProviderPicker,
  resolveActiveProviderState,
  syncProviderForSelectedModel,
} from '../../commands/provider/index.js'
import { getCommandRuntime } from '../../commands/session_commands.js'
import { useTerminalSize } from '../../hooks/use_terminal_size.js'
import { Box } from '../../ink/components/box.js'
import { useInput } from '../../ink/hooks/use_input.js'
import { useAppState, useSetAppState } from '../../state/app_state.js'
import type { LocalJsxCommandContext } from '../../types/command.js'
import { getGlobalConfig, saveGlobalConfig } from '../../utilities/config.js'
import { getDefaultMainLoopModel } from '../../utilities/model/model.js'
import { applySettingsChange } from '../../utilities/settings/apply_settings_change.js'
import { updateSettingsForSource } from '../../utilities/settings/settings.js'
import type { ThemeName } from '../../utilities/theme.js'
import { ActiveTextInputContext } from '../../hooks/use_text_input.js'
import { useTheme } from '../design_system/theme_provider.js'
import { ThemedText } from '../design_system/themed_text.js'
import {
  LanguagePicker,
  persistPreferredLanguage,
} from '../language_picker.js'
import { ModelPicker } from '../model_picker.js'
import { OutputStylePicker } from '../output_style_picker.js'
import { SearchBox } from '../search_box.js'
import { ThemePicker } from '../theme_picker.js'

type SubMenuKind =
  | 'Theme'
  | 'Model'
  | 'Provider'
  | 'OutputStyle'
  | 'Language'

type ConfigSettingItem =
  | {
      id: string
      label: string
      type: 'boolean'
      value: boolean
      onToggle: (next: boolean) => void
    }
  | {
      id: string
      label: string
      type: 'enum'
      value: string
      options: readonly string[]
      onCycle: (next: string) => void
    }
  | {
      id: string
      label: string
      type: 'submenu'
      value: string
      submenu: SubMenuKind
    }

const THEME_LABELS: Record<string, string> = {
  dark: 'Dark mode',
  light: 'Light mode',
  'dark-daltonized': 'Dark mode (colorblind-friendly)',
  'light-daltonized': 'Light mode (colorblind-friendly)',
  'dark-ansi': 'Dark mode (ANSI colors only)',
  'light-ansi': 'Light mode (ANSI colors only)',
}

const PERMISSION_MODE_LABELS: Record<string, string> = {
  default: 'Default (ask before edits/shell)',
  acceptEdits: 'Accept edits',
  plan: 'Plan mode (read-only)',
  dontAsk: "Don't ask (fail-closed)",
}

export type ConfigTabProps = {
  context?: LocalJsxCommandContext
  isActive: boolean
  headerFocused: boolean
  onFocusHeader: () => void
  onEnterContent: () => void
  onSubmenuOpenChange: (isOpen: boolean) => void
  onOwnsEscapeChange: (ownsEsc: boolean) => void
  onChangesSummaryChange?: (summary: string | undefined) => void
  onClose: (summary?: string) => void
}

export function ConfigTab({
  context,
  isActive,
  headerFocused,
  onFocusHeader,
  onEnterContent,
  onSubmenuOpenChange,
  onOwnsEscapeChange,
  onChangesSummaryChange,
  onClose,
}: ConfigTabProps): React.ReactNode {
  const { columns, rows } = useTerminalSize()
  const maxVisible = Math.max(6, Math.min(14, rows - 12))
  const labelColWidth = Math.min(46, Math.max(28, Math.floor(columns * 0.54)))

  const [theme, setTheme] = useTheme()
  const [globalConfig, setGlobalConfig] = useState(() => getGlobalConfig())
  const settings = useAppState(s => s.settings)
  const verbose = useAppState(s => s.verbose)
  const thinkingEnabled = useAppState(s => s.thinkingEnabled)
  const fastMode = useAppState(s => s.fastMode)
  const mainLoopModel = useAppState(s => s.mainLoopModel)
  const sessionModel = useAppState(s => s.mainLoopModelForSession)
  const setAppState = useSetAppState()

  const [searchQuery, setSearchQuery] = useState('')
  const [isSearchMode, setIsSearchMode] = useState(false)
  const [selectedIndex, setSelectedIndex] = useState(0)
  const [scrollOffset, setScrollOffset] = useState(0)
  const [submenu, setSubmenu] = useState<SubMenuKind | null>(null)
  const [changedLabels, setChangedLabels] = useState<string[]>([])

  const activeTextInputCtx = React.useContext(ActiveTextInputContext)

  useEffect(() => {
    if (!isActive || !isSearchMode || submenu !== null || headerFocused) {
      return
    }
    return activeTextInputCtx?.register()
  }, [activeTextInputCtx, headerFocused, isActive, isSearchMode, submenu])

  const openSubmenu = useCallback(
    (next: SubMenuKind | null) => {
      setSubmenu(next)
      onSubmenuOpenChange(next !== null)
    },
    [onSubmenuOpenChange],
  )

  useEffect(() => {
    onOwnsEscapeChange(
      isActive && (submenu !== null || (isSearchMode && !headerFocused)),
    )
  }, [headerFocused, isActive, isSearchMode, onOwnsEscapeChange, submenu])

  useEffect(() => {
    onChangesSummaryChange?.(
      changedLabels.length > 0 ? changedLabels.join('\n') : undefined,
    )
  }, [changedLabels, onChangesSummaryChange])

  const recordChange = useCallback((summary: string) => {
    setChangedLabels(prev => {
      const prefix = summary.split(':')[0] ?? summary
      const without = prev.filter(item => !item.startsWith(`${prefix}:`))
      return [...without, summary]
    })
  }, [])

  const providerState = useMemo(
    () => resolveActiveProviderState(context),
    [context, mainLoopModel, sessionModel, settings],
  )

  const activeModel =
    sessionModel ?? mainLoopModel ?? getDefaultMainLoopModel()

  const items = useMemo<ConfigSettingItem[]>(() => {
    const runtime = context ? getCommandRuntime(context) : undefined
    return [
      {
        id: 'autoCompactEnabled',
        label: 'Auto-compact',
        type: 'boolean',
        value: globalConfig.autoCompactEnabled ?? true,
        onToggle: next => {
          saveGlobalConfig(c => ({ ...c, autoCompactEnabled: next }))
          setGlobalConfig(getGlobalConfig())
          recordChange(`Auto-compact: ${next}`)
        },
      },
      {
        id: 'spinnerTipsEnabled',
        label: 'Show tips',
        type: 'boolean',
        value: settings.spinnerTipsEnabled ?? true,
        onToggle: next => {
          updateSettingsForSource('userSettings', { spinnerTipsEnabled: next })
          applySettingsChange('userSettings', setAppState)
          recordChange(`Show tips: ${next}`)
        },
      },
      {
        id: 'prefersReducedMotion',
        label: 'Reduce motion',
        type: 'boolean',
        value: settings.prefersReducedMotion ?? false,
        onToggle: next => {
          updateSettingsForSource('userSettings', {
            prefersReducedMotion: next,
          })
          applySettingsChange('userSettings', setAppState)
          recordChange(`Reduce motion: ${next}`)
        },
      },
      {
        id: 'thinkingEnabled',
        label: 'Thinking mode',
        type: 'boolean',
        value: thinkingEnabled ?? true,
        onToggle: next => {
          setAppState(prev => ({ ...prev, thinkingEnabled: next }))
          updateSettingsForSource('userSettings', {
            alwaysThinkingEnabled: next,
          })
          applySettingsChange('userSettings', setAppState)
          recordChange(`Thinking mode: ${next}`)
        },
      },
      {
        id: 'fastMode',
        label: 'Fast mode',
        type: 'boolean',
        value: Boolean(fastMode ?? settings.fastMode),
        onToggle: next => {
          setAppState(prev => ({ ...prev, fastMode: next }))
          updateSettingsForSource('userSettings', {
            fastMode: next ? true : undefined,
          })
          applySettingsChange('userSettings', setAppState)
          recordChange(`Fast mode: ${next ? 'ON' : 'OFF'}`)
        },
      },
      {
        id: 'fileCheckpointingEnabled',
        label: 'Rewind code (checkpoints)',
        type: 'boolean',
        value: globalConfig.fileCheckpointingEnabled ?? true,
        onToggle: next => {
          saveGlobalConfig(c => ({ ...c, fileCheckpointingEnabled: next }))
          setGlobalConfig(getGlobalConfig())
          recordChange(`Rewind code: ${next}`)
        },
      },
      {
        id: 'verbose',
        label: 'Verbose output',
        type: 'boolean',
        value: Boolean(verbose),
        onToggle: next => {
          setAppState(prev => ({ ...prev, verbose: next }))
          saveGlobalConfig(c => ({ ...c, verbose: next }))
          setGlobalConfig(getGlobalConfig())
          updateSettingsForSource('userSettings', { verbose: next })
          applySettingsChange('userSettings', setAppState)
          recordChange(`Verbose output: ${next}`)
        },
      },
      {
        id: 'terminalProgressBarEnabled',
        label: 'Terminal progress bar',
        type: 'boolean',
        value: globalConfig.terminalProgressBarEnabled ?? true,
        onToggle: next => {
          saveGlobalConfig(c => ({ ...c, terminalProgressBarEnabled: next }))
          setGlobalConfig(getGlobalConfig())
          recordChange(`Terminal progress bar: ${next}`)
        },
      },
      {
        id: 'showTurnDuration',
        label: 'Show turn duration',
        type: 'boolean',
        value: globalConfig.showTurnDuration ?? true,
        onToggle: next => {
          saveGlobalConfig(c => ({ ...c, showTurnDuration: next }))
          setGlobalConfig(getGlobalConfig())
          recordChange(`Show turn duration: ${next}`)
        },
      },
      {
        id: 'defaultPermissionMode',
        label: 'Default permission mode',
        type: 'enum',
        value: settings.permissions?.defaultMode ?? 'default',
        options: ['default', 'acceptEdits', 'plan', 'dontAsk'],
        onCycle: next => {
          const mode = next as 'default' | 'acceptEdits' | 'plan' | 'dontAsk'
          setAppState(prev => ({
            ...prev,
            toolPermissionContext: {
              ...prev.toolPermissionContext,
              mode,
            },
          }))
          updateSettingsForSource('userSettings', {
            permissions: {
              defaultMode: mode,
            },
          })
          applySettingsChange('userSettings', setAppState)
          recordChange(`Default permission mode: ${mode}`)
        },
      },
      {
        id: 'respectGitignore',
        label: 'Respect .gitignore in file picker',
        type: 'boolean',
        value: globalConfig.respectGitignore ?? true,
        onToggle: next => {
          saveGlobalConfig(c => ({ ...c, respectGitignore: next }))
          setGlobalConfig(getGlobalConfig())
          recordChange(`Respect .gitignore: ${next}`)
        },
      },
      {
        id: 'copyFullResponse',
        label: 'Always copy full response (skip /copy picker)',
        type: 'boolean',
        value: globalConfig.copyFullResponse ?? false,
        onToggle: next => {
          saveGlobalConfig(c => ({ ...c, copyFullResponse: next }))
          setGlobalConfig(getGlobalConfig())
          recordChange(`Always copy full response: ${next}`)
        },
      },
      {
        id: 'editorMode',
        label: 'Editor mode',
        type: 'enum',
        value: globalConfig.editorMode === 'vim' ? 'vim' : 'normal',
        options: ['normal', 'vim'],
        onCycle: next => {
          const mode = next === 'vim' ? 'vim' : 'normal'
          runtime?.onToggleVim?.(mode === 'vim')
          saveGlobalConfig(c => ({ ...c, editorMode: mode }))
          setGlobalConfig(getGlobalConfig())
          recordChange(`Editor mode: ${mode}`)
        },
      },
      {
        id: 'notifChannel',
        label: 'Notifications',
        type: 'enum',
        value: globalConfig.preferredNotifChannel ?? 'auto',
        options: [
          'auto',
          'iterm2',
          'terminal_bell',
          'iterm2_with_bell',
          'kitty',
          'ghostty',
          'notifications_disabled',
        ],
        onCycle: next => {
          saveGlobalConfig(c => ({
            ...c,
            preferredNotifChannel:
              next as typeof c.preferredNotifChannel,
          }))
          setGlobalConfig(getGlobalConfig())
          recordChange(`Notifications: ${next}`)
        },
      },
      {
        id: 'theme',
        label: 'Theme',
        type: 'submenu',
        value: THEME_LABELS[theme] ?? theme,
        submenu: 'Theme',
      },
      {
        id: 'model',
        label: 'Model',
        type: 'submenu',
        value: activeModel,
        submenu: 'Model',
      },
      {
        id: 'provider',
        label: 'API provider',
        type: 'submenu',
        value: `${providerState.activeProvider} (${providerState.activeBaseUrl})`,
        submenu: 'Provider',
      },
      {
        id: 'outputStyle',
        label: 'Output style',
        type: 'submenu',
        value: settings.outputStyle ?? 'default',
        submenu: 'OutputStyle',
      },
      {
        id: 'language',
        label: 'Language',
        type: 'submenu',
        value:
          typeof settings.language === 'string' && settings.language.trim()
            ? settings.language
            : 'Default (English)',
        submenu: 'Language',
      },
    ]
  }, [
    activeModel,
    context,
    fastMode,
    globalConfig,
    providerState.activeBaseUrl,
    providerState.activeProvider,
    recordChange,
    setAppState,
    settings,
    theme,
    thinkingEnabled,
    verbose,
  ])

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    if (!q) return items
    return items.filter(
      item =>
        item.label.toLowerCase().includes(q) ||
        item.id.toLowerCase().includes(q) ||
        String(item.value).toLowerCase().includes(q) ||
        ('options' in item &&
          item.options.some(opt => opt.toLowerCase().includes(q))),
    )
  }, [items, searchQuery])

  useEffect(() => {
    setSelectedIndex(prev =>
      filteredItems.length === 0
        ? 0
        : Math.min(prev, filteredItems.length - 1),
    )
    setScrollOffset(prev =>
      filteredItems.length <= maxVisible
        ? 0
        : Math.min(prev, Math.max(0, filteredItems.length - maxVisible)),
    )
  }, [filteredItems.length, maxVisible])

  const adjustScroll = useCallback(
    (nextIndex: number) => {
      setScrollOffset(prev => {
        if (nextIndex < prev) return nextIndex
        if (nextIndex >= prev + maxVisible) {
          return nextIndex - maxVisible + 1
        }
        return prev
      })
    },
    [maxVisible],
  )

  const activateItem = useCallback(
    (direction: 1 | -1 = 1) => {
      const item = filteredItems[selectedIndex]
      if (!item) return
      if (item.type === 'boolean') {
        item.onToggle(!item.value)
      } else if (item.type === 'enum') {
        const idx = item.options.indexOf(item.value)
        const nextIdx =
          (idx + direction + item.options.length) % item.options.length
        item.onCycle(item.options[nextIdx]!)
      } else if (item.type === 'submenu') {
        openSubmenu(item.submenu)
      }
    },
    [filteredItems, openSubmenu, selectedIndex],
  )

  useInput(
    (input, key, event) => {
      if (!isActive || submenu !== null) return

      if (headerFocused) {
        if (key.downArrow || key.return) {
          onEnterContent()
          event.stopImmediatePropagation()
        }
        return
      }

      if (isSearchMode) {
        if (key.escape) {
          if (searchQuery.length > 0) {
            setSearchQuery('')
          } else {
            setIsSearchMode(false)
          }
          event.stopImmediatePropagation()
          return
        }
        if (key.upArrow) {
          setIsSearchMode(false)
          onFocusHeader()
          event.stopImmediatePropagation()
          return
        }
        if (key.downArrow || key.return) {
          setIsSearchMode(false)
          setSelectedIndex(0)
          setScrollOffset(0)
          event.stopImmediatePropagation()
          return
        }
        if (key.backspace || key.delete) {
          setSearchQuery(prev => prev.slice(0, -1))
          event.stopImmediatePropagation()
          return
        }
        if (
          input &&
          !key.ctrl &&
          !key.meta &&
          !key.tab &&
          input >= ' '
        ) {
          setSearchQuery(prev => prev + input)
          event.stopImmediatePropagation()
        }
        return
      }

      // List navigation mode (printable chars including j/k enter search directly like v1)
      if (key.upArrow) {
        if (selectedIndex === 0) {
          setIsSearchMode(true)
          setScrollOffset(0)
        } else {
          const next = selectedIndex - 1
          setSelectedIndex(next)
          adjustScroll(next)
        }
        event.stopImmediatePropagation()
        return
      }

      if (key.downArrow) {
        if (filteredItems.length > 0) {
          const next = Math.min(filteredItems.length - 1, selectedIndex + 1)
          setSelectedIndex(next)
          adjustScroll(next)
        }
        event.stopImmediatePropagation()
        return
      }

      if (input === '/') {
        setIsSearchMode(true)
        event.stopImmediatePropagation()
        return
      }

      if (input === ' ' || key.return) {
        activateItem(1)
        event.stopImmediatePropagation()
        return
      }

      if (key.leftArrow || key.rightArrow) {
        const current = filteredItems[selectedIndex]
        if (current && (current.type === 'boolean' || current.type === 'enum')) {
          activateItem(key.leftArrow ? -1 : 1)
          event.stopImmediatePropagation()
          return
        }
      }

      // Printable characters directly activate live search filter (matching v1 Config.tsx)
      if (
        input &&
        input.length >= 1 &&
        !key.ctrl &&
        !key.meta &&
        !key.tab &&
        !key.escape &&
        input >= ' '
      ) {
        setIsSearchMode(true)
        setSearchQuery(prev => prev + input)
        setSelectedIndex(0)
        setScrollOffset(0)
        event.stopImmediatePropagation()
        return
      }

      if (key.escape) {
        onClose(
          changedLabels.length > 0
            ? changedLabels.join('\n')
            : undefined,
        )
        event.stopImmediatePropagation()
      }
    },
    { isActive: isActive && submenu === null },
  )

  if (submenu === 'Theme') {
    return (
      <ThemePicker
        hideEscToCancel={false}
        onSelect={(nextTheme: ThemeName) => {
          setTheme(nextTheme)
          saveGlobalConfig(c => ({ ...c, theme: nextTheme }))
          setGlobalConfig(getGlobalConfig())
          recordChange(`Theme: ${THEME_LABELS[nextTheme] ?? nextTheme}`)
          openSubmenu(null)
        }}
        onCancel={() => openSubmenu(null)}
      />
    )
  }

  if (submenu === 'Model') {
    return (
      <ModelPicker
        currentModel={activeModel}
        onSelect={modelId => {
          syncProviderForSelectedModel(modelId, setAppState)
          setAppState(prev => ({
            ...prev,
            mainLoopModelForSession: modelId,
          }))
          recordChange(`Model: ${modelId}`)
          openSubmenu(null)
        }}
        onCancel={() => openSubmenu(null)}
      />
    )
  }

  if (submenu === 'Provider') {
    return (
      <ProviderPicker
        currentProvider={providerState.activeProvider}
        currentBaseUrl={providerState.customBaseUrl}
        onSelect={selection => {
          const normalized = normalizeProviderName(selection.provider)
          if (normalized && context) {
            const def = getProviderDefinition(normalized)
            const customBaseUrl =
              selection.baseUrl && selection.baseUrl !== def?.defaultBaseUrl
                ? selection.baseUrl
                : undefined
            const applied = applyProviderSwitch(
              normalized,
              customBaseUrl,
              context,
            )
            recordChange(
              `API provider: ${applied.provider} (${applied.model})`,
            )
          }
          openSubmenu(null)
        }}
        onCancel={() => openSubmenu(null)}
      />
    )
  }

  if (submenu === 'OutputStyle') {
    return (
      <OutputStylePicker
        currentStyle={settings.outputStyle ?? 'default'}
        onSelect={styleName => {
          updateSettingsForSource('userSettings', { outputStyle: styleName })
          applySettingsChange('userSettings', setAppState)
          recordChange(`Output style: ${styleName}`)
          openSubmenu(null)
        }}
        onCancel={() => openSubmenu(null)}
      />
    )
  }

  if (submenu === 'Language') {
    return (
      <LanguagePicker
        currentLanguage={
          typeof settings.language === 'string' ? settings.language : undefined
        }
        onSelect={langCode => {
          persistPreferredLanguage(langCode)
          applySettingsChange('userSettings', setAppState)
          recordChange(`Language: ${langCode}`)
          openSubmenu(null)
        }}
        onCancel={() => openSubmenu(null)}
      />
    )
  }

  const visibleSlice = filteredItems.slice(
    scrollOffset,
    scrollOffset + maxVisible,
  )
  const moreBelow = Math.max(
    0,
    filteredItems.length - (scrollOffset + visibleSlice.length),
  )

  return (
    <Box flexDirection="column" gap={1} width="100%">
      <SearchBox
        query={searchQuery}
        isFocused={isSearchMode && !headerFocused}
        placeholder="Search settings… (press / to filter)"
        matchCount={searchQuery ? filteredItems.length : undefined}
        activeMatchIndex={selectedIndex}
      />

      <Box flexDirection="column">
        {filteredItems.length === 0 ? (
          <ThemedText dimColor italic>
            No settings match &quot;{searchQuery}&quot;
          </ThemedText>
        ) : (
          <>
            {scrollOffset > 0 ? (
              <ThemedText dimColor>
                {figures.arrowUp} {scrollOffset} more above
              </ThemedText>
            ) : null}

            {visibleSlice.map((setting, idx) => {
              const actualIdx = scrollOffset + idx
              const isSelected =
                actualIdx === selectedIndex &&
                !headerFocused &&
                !isSearchMode

              const displayVal =
                setting.type === 'boolean'
                  ? String(setting.value)
                  : setting.id === 'defaultPermissionMode'
                    ? (PERMISSION_MODE_LABELS[setting.value] ?? setting.value)
                    : setting.value

              return (
                <Box key={setting.id} flexDirection="row" gap={1}>
                  <Box width={labelColWidth} flexShrink={0}>
                    <ThemedText
                      color={isSelected ? 'suggestion' : undefined}
                      bold={isSelected}
                      wrap="truncate-end"
                    >
                      {isSelected ? figures.pointer : ' '} {setting.label}
                    </ThemedText>
                  </Box>
                  <Box flexShrink={1}>
                    <ThemedText
                      color={
                        isSelected
                          ? 'suggestion'
                          : setting.type === 'boolean' && setting.value
                            ? 'success'
                            : undefined
                      }
                      dimColor={!isSelected && setting.type !== 'boolean'}
                      wrap="truncate-end"
                    >
                      {displayVal}
                    </ThemedText>
                  </Box>
                </Box>
              )
            })}

            {moreBelow > 0 ? (
              <ThemedText dimColor>
                {figures.arrowDown} {moreBelow} more below
              </ThemedText>
            ) : null}
          </>
        )}
      </Box>

      <ThemedText dimColor>
        {headerFocused
          ? '←/→ or Tab to switch tabs · ↓/Enter to return to settings · Esc to close'
          : isSearchMode
            ? 'Type to filter · ↓/Enter to select · Esc to clear'
            : 'Enter/Space to change · / to search · Tab to switch tabs · Esc to close'}
      </ThemedText>
    </Box>
  )
}
