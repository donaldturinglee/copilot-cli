import React, { useCallback, useMemo, useState } from 'react'
import { useTerminalSize } from '../../../hooks/use_terminal_size.js'
import { Box } from '../../../ink/components/box.js'
import { useInput } from '../../../ink/hooks/use_input.js'
import { useAppState, useSetAppState } from '../../../state/app_state.js'
import type {
  PermissionUpdate,
  PermissionUpdateDestination,
} from '../../../types/permissions.js'
import { expandPath } from '../../../utilities/path.js'
import { permissionRuleValueToString } from '../../../utilities/permissions/permission_rule_parser.js'
import { applyPermissionUpdate } from '../../../utilities/permissions/permission_update.js'
import type { EditableSettingSource } from '../../../utilities/settings/constants.js'
import {
  getSettingsForSource,
  updateSettingsForSource,
} from '../../../utilities/settings/settings.js'
import { Byline } from '../../design_system/byline.js'
import { Dialog } from '../../design_system/dialog.js'
import { KeyboardShortcutHint } from '../../design_system/keyboard_shortcut_hint.js'
import { Tab, Tabs } from '../../design_system/tabs.js'
import { ThemedText } from '../../design_system/themed_text.js'
import { AddPermissionRuleForm } from './add_permission_rule.js'
import {
  collectPermissionRuleEntries,
  formatRuleExpression,
  isRemovableRuleSource,
  type PermissionRuleEntry,
  PermissionRuleList,
  parseRuleExpression,
} from './permission_rule_list.js'
import {
  type RecentDenialItem,
  RecentDenialsTab,
} from './recent_denials_tab.js'
import {
  collectWorkspaceDirectories,
  WorkspaceDirectoriesTab,
} from './workspace_directories_tab.js'

export type PermissionsManagerTab =
  | 'allow'
  | 'deny'
  | 'directories'
  | 'denials'

const TAB_ORDER: readonly PermissionsManagerTab[] = [
  'allow',
  'deny',
  'directories',
  'denials',
]

function isWritableSettingsDestination(
  dest: PermissionUpdateDestination,
): dest is EditableSettingSource {
  return (
    dest === 'localSettings' ||
    dest === 'projectSettings' ||
    dest === 'userSettings'
  )
}

/**
 * Persists a `PermissionUpdate` to its target settings JSON file when
 * `update.destination` is `'localSettings' | 'projectSettings' | 'userSettings'`.
 */
export function persistPermissionManagerUpdate(update: PermissionUpdate): {
  persisted: boolean
  error?: string
} {
  if (!isWritableSettingsDestination(update.destination)) {
    return { persisted: false }
  }

  const current = getSettingsForSource(update.destination) ?? {}
  const currentPerms = current.permissions ?? {}

  switch (update.type) {
    case 'addRules': {
      const key = update.behavior
      const existing = [...(currentPerms[key] ?? [])]
      const added = update.rules.map(formatRuleExpression)
      const merged = Array.from(new Set([...existing, ...added]))
      const res = updateSettingsForSource(update.destination, {
        permissions: {
          ...currentPerms,
          [key]: merged,
        },
      })
      return res.error
        ? { persisted: false, error: res.error.message }
        : { persisted: true }
    }
    case 'replaceRules': {
      const key = update.behavior
      const next = update.rules.map(formatRuleExpression)
      const res = updateSettingsForSource(update.destination, {
        permissions: {
          ...currentPerms,
          [key]: next,
        },
      })
      return res.error
        ? { persisted: false, error: res.error.message }
        : { persisted: true }
    }
    case 'removeRules': {
      const key = update.behavior
      const removalSet = new Set<string>()
      for (const rule of update.rules) {
        removalSet.add(formatRuleExpression(rule))
        removalSet.add(permissionRuleValueToString(rule))
      }
      const filtered = (currentPerms[key] ?? []).filter(
        entry => !removalSet.has(entry),
      )
      const res = updateSettingsForSource(update.destination, {
        permissions: {
          ...currentPerms,
          [key]: filtered,
        },
      })
      return res.error
        ? { persisted: false, error: res.error.message }
        : { persisted: true }
    }
    case 'addDirectories': {
      const existing = [...(currentPerms.additionalDirectories ?? [])]
      const merged = Array.from(new Set([...existing, ...update.directories]))
      const res = updateSettingsForSource(update.destination, {
        permissions: {
          ...currentPerms,
          additionalDirectories: merged,
        },
      })
      return res.error
        ? { persisted: false, error: res.error.message }
        : { persisted: true }
    }
    case 'removeDirectories': {
      const removalSet = new Set<string>()
      for (const dir of update.directories) {
        removalSet.add(dir)
        removalSet.add(expandPath(dir))
      }
      const filtered = (currentPerms.additionalDirectories ?? []).filter(
        entry => !removalSet.has(entry) && !removalSet.has(expandPath(entry)),
      )
      const res = updateSettingsForSource(update.destination, {
        permissions: {
          ...currentPerms,
          additionalDirectories: filtered,
        },
      })
      return res.error
        ? { persisted: false, error: res.error.message }
        : { persisted: true }
    }
    case 'setMode': {
      const res = updateSettingsForSource(update.destination, {
        permissions: {
          ...currentPerms,
          defaultMode: update.mode,
        },
      })
      return res.error
        ? { persisted: false, error: res.error.message }
        : { persisted: true }
    }
  }
}

function summarizeUpdate(update: PermissionUpdate): string {
  switch (update.type) {
    case 'addRules': {
      const exprs = update.rules.map(formatRuleExpression).join(', ')
      return `Added ${update.behavior} rule ${exprs} (${update.destination})`
    }
    case 'removeRules': {
      const exprs = update.rules.map(formatRuleExpression).join(', ')
      return `Removed ${update.behavior} rule ${exprs} (${update.destination})`
    }
    case 'replaceRules':
      return `Updated ${update.behavior} rules (${update.destination})`
    case 'addDirectories':
      return `Added workspace directory ${update.directories.join(', ')} (${update.destination})`
    case 'removeDirectories':
      return `Removed workspace directory ${update.directories.join(', ')} (${update.destination})`
    case 'setMode':
      return `Set default permission mode to ${update.mode} (${update.destination})`
  }
}

export type PermissionsManagerDialogProps = {
  onClose: (summary?: string) => void
  initialTab?: PermissionsManagerTab
  recentDenials?: readonly RecentDenialItem[]
  persistToDisk?: boolean
}

export function PermissionsManagerDialog({
  onClose,
  initialTab = 'allow',
  recentDenials,
  persistToDisk = true,
}: PermissionsManagerDialogProps): React.ReactNode {
  const permissionContext = useAppState(s => s.toolPermissionContext)
  const setAppState = useSetAppState()

  const [activeTab, setActiveTab] = useState<PermissionsManagerTab>(initialTab)
  const [addingRuleTab, setAddingRuleTab] = useState<'allow' | 'deny' | null>(
    null,
  )
  const [isAddingDirectory, setIsAddingDirectory] = useState(false)
  const [statusMessage, setStatusMessage] = useState<string | null>(null)
  const [appliedSummaries, setAppliedSummaries] = useState<string[]>([])

  const isEditingForm = addingRuleTab !== null || isAddingDirectory

  const allowEntries = useMemo(
    () => collectPermissionRuleEntries(permissionContext, ['allow', 'ask']),
    [permissionContext],
  )
  const denyEntries = useMemo(
    () => collectPermissionRuleEntries(permissionContext, 'deny'),
    [permissionContext],
  )
  const directoryEntries = useMemo(
    () => collectWorkspaceDirectories(permissionContext),
    [permissionContext],
  )

  const handleApplyUpdate = useCallback(
    (update: PermissionUpdate) => {
      setAppState(prev => ({
        ...prev,
        toolPermissionContext: applyPermissionUpdate(
          prev.toolPermissionContext,
          update,
        ),
      }))

      let notice = summarizeUpdate(update)
      if (persistToDisk && update.destination !== 'session') {
        const persisted = persistPermissionManagerUpdate(update)
        if (persisted.error) {
          notice = `${notice} [disk warning: ${persisted.error}]`
        }
      }

      setStatusMessage(notice)
      setAppliedSummaries(prev => [...prev, notice])
      setAddingRuleTab(null)
    },
    [persistToDisk, setAppState],
  )

  const handleDeleteRule = useCallback(
    (entry: PermissionRuleEntry) => {
      if (!isRemovableRuleSource(entry.source)) return
      handleApplyUpdate({
        type: 'removeRules',
        behavior: entry.behavior,
        destination: entry.source,
        rules: [parseRuleExpression(entry.rawRule)],
      })
    },
    [handleApplyUpdate],
  )

  const handleClose = useCallback(() => {
    const summary =
      appliedSummaries.length > 0 ? appliedSummaries.join('\n') : undefined
    onClose(summary)
  }, [appliedSummaries, onClose])

  const { columns } = useTerminalSize()
  const dialogWidth = Math.min(84, Math.max(48, columns - 4))

  useInput((_input, key, event) => {
    if ((key.tab || key.leftArrow || key.rightArrow) && !isEditingForm) {
      const idx = TAB_ORDER.indexOf(activeTab)
      const delta = key.leftArrow || (key.tab && key.shift) ? -1 : 1
      const next =
        TAB_ORDER[(idx + delta + TAB_ORDER.length) % TAB_ORDER.length] ??
        'allow'
      setActiveTab(next)
      setAddingRuleTab(null)
      setIsAddingDirectory(false)
      event.stopImmediatePropagation()
      return
    }

    if (key.escape && !isEditingForm) {
      handleClose()
      event.stopImmediatePropagation()
    }
  })

  return (
    <Dialog
      title={`Permissions & Workspace Rules (mode: ${permissionContext.mode})`}
      width={dialogWidth}
      overlayId="permissions-manager-dialog"
      onCancel={isEditingForm ? undefined : handleClose}
      isCancelActive={false}
      hideInputGuide={true}
      footer={
        isEditingForm ? undefined : (
          <Byline>
            <KeyboardShortcutHint shortcut="Tab/←/→" action="switch tabs" />
            <KeyboardShortcutHint shortcut="Esc" action="to close" />
          </Byline>
        )
      }
    >
      <Box flexDirection="column" gap={1}>
        <Tabs activeTabId={activeTab} isActive={false}>
          <Tab id="allow" title={`Allow (${allowEntries.length})`}>
            {addingRuleTab === 'allow' ? (
              <AddPermissionRuleForm
                defaultBehavior="allow"
                isActive={activeTab === 'allow'}
                onSubmit={handleApplyUpdate}
                onCancel={() => setAddingRuleTab(null)}
              />
            ) : (
              <PermissionRuleList
                entries={allowEntries}
                emptyMessage="No allow or ask permission rules configured."
                showBehaviorBadge={allowEntries.some(e => e.behavior === 'ask')}
                isActive={activeTab === 'allow'}
                onDeleteRule={handleDeleteRule}
                onRequestAdd={() => setAddingRuleTab('allow')}
              />
            )}
          </Tab>

          <Tab id="deny" title={`Deny (${denyEntries.length})`}>
            {addingRuleTab === 'deny' ? (
              <AddPermissionRuleForm
                defaultBehavior="deny"
                isActive={activeTab === 'deny'}
                onSubmit={handleApplyUpdate}
                onCancel={() => setAddingRuleTab(null)}
              />
            ) : (
              <PermissionRuleList
                entries={denyEntries}
                emptyMessage="No deny permission rules configured."
                isActive={activeTab === 'deny'}
                onDeleteRule={handleDeleteRule}
                onRequestAdd={() => setAddingRuleTab('deny')}
              />
            )}
          </Tab>

          <Tab
            id="directories"
            title={`Directories (${directoryEntries.length})`}
          >
            <WorkspaceDirectoriesTab
              permissionContext={permissionContext}
              isActive={activeTab === 'directories'}
              onModeChange={setIsAddingDirectory}
              onApplyUpdate={handleApplyUpdate}
            />
          </Tab>

          <Tab id="denials" title="Recent Denials">
            <RecentDenialsTab
              denials={recentDenials}
              isActive={activeTab === 'denials'}
              onPromoteToAllow={update => handleApplyUpdate(update)}
            />
          </Tab>
        </Tabs>

        {statusMessage ? (
          <ThemedText color="success">{statusMessage}</ThemedText>
        ) : null}
      </Box>
    </Dialog>
  )
}
