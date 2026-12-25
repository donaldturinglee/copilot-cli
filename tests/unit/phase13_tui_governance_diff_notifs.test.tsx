import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { execFileSync } from 'child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import React from 'react'
import { PassThrough } from 'stream'
import {
  resetStateForTests,
  setCwdState,
  setOriginalCwd,
} from '../../src/bootstrap/state.js'
import { ThemeProvider } from '../../src/components/design_system/theme_provider.js'
import {
  DiffDialog,
  type DiffFileEntry,
  loadGitDiffFiles,
  parseGitDiffOutput,
  summarizeDiffLines,
} from '../../src/components/diff/diff_dialog.js'
import {
  LanguagePicker,
  SUPPORTED_LANGUAGES,
} from '../../src/components/language_picker.js'
import {
  collectPermissionRuleEntries,
  formatRuleExpression,
  parseRuleExpression,
} from '../../src/components/permissions/rules/permission_rule_list.js'
import { PermissionsManagerDialog } from '../../src/components/permissions/rules/permissions_manager_dialog.js'
import {
  ExpandShellOutputProvider,
  truncateShellOutputLines,
  useExpandShellOutput,
} from '../../src/components/shell/expand_shell_output_context.js'
import { ShellProgressMessage } from '../../src/components/shell/shell_progress_message.js'
import { formatElapsedDuration } from '../../src/components/shell/shell_time_display.js'
import {
  inspectWorktreeDirtyState,
  type WorktreeExitAction,
  WorktreeExitDialog,
} from '../../src/components/worktree_exit_dialog.js'
import {
  clearPendingNotificationTimer,
  type Notification,
  useNotifications,
} from '../../src/context/notifications.js'
import {
  useIdeStatusNotification,
  useLspStatusNotification,
  useMcpConnectivityNotification,
  usePluginStatusNotification,
  useRateLimitNotification,
  useSettingsErrorsNotification,
  useStatusNotifications,
  useSubsystemHealthNotifications,
} from '../../src/hooks/notifs/status_notifications.js'
import { render, Text } from '../../src/ink.js'
import { KeybindingSetup } from '../../src/keybindings/keybinding_provider_setup.js'
import { resetClaudeAiLimitsForTesting } from '../../src/services/claude_ai_limits.js'
import { AppStateProvider, useAppState } from '../../src/state/app_state.js'
import { createAppStateStore } from '../../src/state/app_state_store.js'
import { getEmptyToolPermissionContext } from '../../src/types/permissions.js'
import { clearAutoModeDenials } from '../../src/utilities/auto_mode_denials.js'
import { gitExe } from '../../src/utilities/git.js'
import { resetSettingsCache } from '../../src/utilities/settings/settings_cache.js'
import { renderToScreenSnapshot } from '../../src/utilities/static_render.js'

function createStreams(columns = 104, rows = 34) {
  const stdout = Object.assign(new PassThrough(), {
    columns,
    rows,
    isTTY: false,
  })
  const stdin = Object.assign(new PassThrough(), {
    isTTY: false,
    setRawMode: () => {},
  })
  return { stdout, stdin }
}

function initTempGitRepo(repoDir: string): void {
  const git = gitExe()
  const execGit = (args: string[]) =>
    execFileSync(git, args, {
      cwd: repoDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
  execGit(['init', '-b', 'main'])
  execGit(['config', 'user.email', 'test@example.com'])
  execGit(['config', 'user.name', 'Test User'])
  execGit(['config', 'commit.gpgsign', 'false'])
  writeFileSync(join(repoDir, 'app.ts'), 'export const a = 1\nexport const b = 2\n', 'utf8')
  execGit(['add', 'app.ts'])
  execGit(['commit', '-m', 'Initial commit'])
}

async function waitFor(predicate: () => boolean, timeoutMs = 1500): Promise<void> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return
    await new Promise(resolve => setTimeout(resolve, 15))
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`)
}

describe('Phase 13 — TUI Permission Rules Manager, Subsystem Health Notifications, Split-Pane Diff, Shell Progress, Worktree Exit & Language Picker', () => {
  let tempRoot: string
  let prevConfigDir: string | undefined

  beforeEach(() => {
    prevConfigDir = process.env.COPILOT_CONFIG_DIR
    resetStateForTests()
    resetSettingsCache()
    clearAutoModeDenials()
    resetClaudeAiLimitsForTesting()
    clearPendingNotificationTimer()

    tempRoot = mkdtempSync(join(tmpdir(), 'copilot-p13-ws6-'))
    process.env.COPILOT_CONFIG_DIR = join(tempRoot, 'user-config')
    setOriginalCwd(tempRoot)
    setCwdState(tempRoot)
  })

  afterEach(() => {
    clearPendingNotificationTimer()
    clearAutoModeDenials()
    resetClaudeAiLimitsForTesting()
    resetSettingsCache()
    resetStateForTests()
    if (prevConfigDir === undefined) {
      delete process.env.COPILOT_CONFIG_DIR
    } else {
      process.env.COPILOT_CONFIG_DIR = prevConfigDir
    }
    rmSync(tempRoot, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 50,
    })
  })

  test('parseRuleExpression, formatRuleExpression, and collectPermissionRuleEntries parse and order rules cleanly', () => {
    expect(parseRuleExpression('Read')).toEqual({ toolName: 'Read' })
    expect(parseRuleExpression('Bash(npm test:*)')).toEqual({
      toolName: 'Bash',
      ruleContent: 'npm test:*',
    })
    expect(parseRuleExpression('FileEdit(src/**)')).toEqual({
      toolName: 'FileEdit',
      ruleContent: 'src/**',
    })
    expect(
      formatRuleExpression({ toolName: 'Bash', ruleContent: 'npm test:*' }),
    ).toBe('Bash(npm test:*)')
    expect(formatRuleExpression({ toolName: 'Read' })).toBe('Read')

    const ctx = {
      ...getEmptyToolPermissionContext(),
      alwaysAllowRules: {
        userSettings: ['Read'],
        policySettings: ['Glob'],
        localSettings: ['Bash(npm test:*)'],
      },
      alwaysDenyRules: {
        projectSettings: ['Bash(rm -rf:*)'],
      },
      alwaysAskRules: {
        session: ['FileEdit(package.json)'],
      },
    }

    const all = collectPermissionRuleEntries(ctx)
    expect(all.map(e => `${e.behavior}:${e.source}:${e.rawRule}`)).toEqual([
      'allow:policySettings:Glob',
      'allow:localSettings:Bash(npm test:*)',
      'allow:userSettings:Read',
      'deny:projectSettings:Bash(rm -rf:*)',
      'ask:session:FileEdit(package.json)',
    ])

    const denyOnly = collectPermissionRuleEntries(ctx, 'deny')
    expect(denyOnly).toHaveLength(1)
    expect(denyOnly[0]).toEqual({
      behavior: 'deny',
      source: 'projectSettings',
      rawRule: 'Bash(rm -rf:*)',
      toolName: 'Bash',
      ruleContent: 'rm -rf:*',
    })
  })

  test('PermissionsManagerDialog supports 4-tab switching, adding/deleting rules, workspace directories, denial promotion, and disk persistence', async () => {
    const store = createAppStateStore({
      toolPermissionContext: {
        ...getEmptyToolPermissionContext(),
        alwaysAllowRules: {
          policySettings: ['Glob'],
          localSettings: ['Read'],
        },
        alwaysDenyRules: {
          localSettings: ['Bash(rm:*)'],
        },
      },
    })
    writeFileSync(
      join(tempRoot, 'local-init.txt'),
      'workspace marker',
      'utf8',
    )

    const { stdout, stdin } = createStreams(104, 32)
    let closedSummary: string | undefined
    let closeCount = 0

    const inst = render(
      <AppStateProvider store={store}>
        <ThemeProvider initialTheme="dark">
          <KeybindingSetup enableWatcher={false}>
            <PermissionsManagerDialog
              recentDenials={[
                {
                  id: 'denial-1',
                  toolName: 'Bash',
                  display: 'git status',
                  reason: 'Auto-mode blocked shell invocation',
                },
              ]}
              onClose={summary => {
                closeCount++
                closedSummary = summary
              }}
            />
          </KeybindingSetup>
        </ThemeProvider>
      </AppStateProvider>,
      { stdout, stdin },
    )

    const getScreen = () => inst.ink.getPlainScreenLines().join('\n')
    expect(getScreen()).toContain('Permissions & Workspace Rules')
    expect(getScreen()).toContain('Glob')
    expect(getScreen()).toContain('[policy]')
    expect(getScreen()).toContain('Read')
    expect(getScreen()).toContain('[local]')

    // 1. Open AddPermissionRuleForm with 'a', type 'Bash(npm test:*)' (contains 'n'!), and submit with Enter
    stdin.write('a')
    inst.flush()
    expect(getScreen()).toContain('Add Permission Rule')

    stdin.write('Bash(npm test:*)')
    inst.flush()
    stdin.write('\r')
    inst.flush()

    expect(closeCount).toBe(0)
    expect(
      store.getState().toolPermissionContext.alwaysAllowRules.localSettings,
    ).toContain('Bash(npm test:*)')

    const localSettingsPath = join(tempRoot, '.copilot', 'settings.local.json')
    const persistedAfterAdd = JSON.parse(
      readFileSync(localSettingsPath, 'utf8'),
    ) as {
      permissions?: { allow?: string[]; additionalDirectories?: string[] }
    }
    expect(persistedAfterAdd.permissions?.allow).toContain('Bash(npm test:*)')

    // 2. Policy rule at index 0 is read-only ('d' must not delete Glob); move down to index 1 ('Read') and delete with 'd'
    stdin.write('d')
    inst.flush()
    expect(
      store.getState().toolPermissionContext.alwaysAllowRules.policySettings,
    ).toEqual(['Glob'])

    stdin.write('\x1b[B') // Down to 'Read'
    inst.flush()
    stdin.write('d')
    inst.flush()
    expect(
      store.getState().toolPermissionContext.alwaysAllowRules.localSettings,
    ).not.toContain('Read')

    // 3. Switch tabs with Tab: Allow -> Deny -> Directories
    stdin.write('\t')
    inst.flush()
    expect(getScreen()).toContain('Bash(rm:*)')

    stdin.write('\t')
    inst.flush()
    expect(getScreen()).toContain(
      'No additional workspace directories configured.',
    )

    // Add a workspace directory in Directories tab
    const extraDir = join(tempRoot, 'shared-pkg')
    stdin.write('a')
    inst.flush()
    stdin.write(extraDir)
    inst.flush()
    stdin.write('\r')
    inst.flush()

    expect(
      store.getState().toolPermissionContext.additionalWorkingDirectories.size,
    ).toBe(1)
    const persistedWithDir = JSON.parse(
      readFileSync(localSettingsPath, 'utf8'),
    ) as { permissions?: { additionalDirectories?: string[] } }
    expect(persistedWithDir.permissions?.additionalDirectories).toContain(
      extraDir,
    )

    // Remove the workspace directory with 'd'
    stdin.write('d')
    inst.flush()
    expect(
      store.getState().toolPermissionContext.additionalWorkingDirectories.size,
    ).toBe(0)

    // 4. Tab to Recent Denials tab and promote denied tool call in one step with Enter
    stdin.write('\t')
    inst.flush()
    expect(getScreen()).toContain('Bash(git status)')
    stdin.write('\r')
    inst.flush()
    expect(
      store.getState().toolPermissionContext.alwaysAllowRules.localSettings,
    ).toContain('Bash(git status)')

    // Shift+Tab navigates back to Directories tab
    stdin.write('\x1b[Z')
    inst.flush()
    expect(getScreen()).toContain(
      'No additional workspace directories configured.',
    )

    // Escape closes dialog with summary
    stdin.write('\x1b')
    await waitFor(() => {
      inst.flush()
      return closeCount === 1
    })
    expect(closeCount).toBe(1)
    expect(closedSummary).toContain('Bash(git status)')

    inst.unmount()
  })

  test('Live subsystem health notification hooks deduplicate repeated states and fire on genuine transitions', () => {
    const store = createAppStateStore()
    const { stdout, stdin } = createStreams(90, 20)
    let notifyApi!: ReturnType<typeof useNotifications>

    type HarnessProps = {
      mcpState: 'connected' | 'failed' | 'disconnected'
      lspError?: string
      settingsErrors: Array<{ file?: string; path: string; message: string }>
      ideConnected: boolean
      fallbackModel?: string | null
      rateStatus: 'allowed' | 'allowed_warning' | 'rejected'
    }

    function HealthHarness(props: HarnessProps) {
      notifyApi = useNotifications()
      useStatusNotifications({ invalidSettingsCount: 0 })
      useMcpConnectivityNotification({
        clients: [{ name: 'github', type: props.mcpState, error: 'ECONNREFUSED' }],
      })
      useLspStatusNotification({
        servers: props.lspError
          ? [{ name: 'tsserver', state: 'error', error: props.lspError, crashCount: 1 }]
          : [{ name: 'tsserver', state: 'running' }],
      })
      useSettingsErrorsNotification({ errors: props.settingsErrors })
      usePluginStatusNotification()
      useIdeStatusNotification({
        connected: props.ideConnected,
        ideName: 'VS Code',
      })
      useRateLimitNotification({
        limits: {
          status: props.rateStatus,
          unifiedRateLimitFallbackAvailable: false,
          rateLimitType: 'five_hour',
          utilization: 0.9,
        },
        fallbackModel: props.fallbackModel,
      })

      const cur = useAppState(s => s.notifications.current) as Notification | null
      const qLen = useAppState(s => s.notifications.queue.length)
      return (
        <Text>
          cur:{cur && 'text' in cur ? cur.text : 'none'}|q:{qLen}
        </Text>
      )
    }

    const baseProps: HarnessProps = {
      mcpState: 'failed',
      lspError: 'spawn ENOENT',
      settingsErrors: [
        { file: 'settings.json', path: 'permissions.allow', message: 'Invalid rule' },
      ],
      ideConnected: true,
      fallbackModel: null,
      rateStatus: 'allowed',
    }

    const inst = render(
      <AppStateProvider store={store}>
        <HealthHarness {...baseProps} />
      </AppStateProvider>,
      { stdout, stdin },
    )

    const collectAllNotifTexts = (): string[] => {
      const state = store.getState()
      const items = [
        ...(state.notifications.current ? [state.notifications.current] : []),
        ...state.notifications.queue,
      ]
      return items.map(n => n.text)
    }

    const initialTexts = collectAllNotifTexts()
    expect(initialTexts.some(t => t.includes('MCP server "github" failed'))).toBe(true)
    expect(initialTexts.some(t => t.includes('LSP server "tsserver" error'))).toBe(true)
    expect(initialTexts.some(t => t.includes('Settings issue in settings.json'))).toBe(true)
    expect(initialTexts.some(t => t.includes('Connected to VS Code'))).toBe(true)

    // Clear all active/queued notifications to simulate timeouts expiring
    for (const n of [
      ...(store.getState().notifications.current
        ? [store.getState().notifications.current!]
        : []),
      ...store.getState().notifications.queue,
    ]) {
      notifyApi.removeNotification(n.key)
    }
    inst.flush()
    expect(collectAllNotifTexts()).toEqual([])

    // Re-rendering with IDENTICAL error state must NOT re-emit any duplicate notifications!
    inst.rerender(
      <AppStateProvider store={store}>
        <HealthHarness
          {...baseProps}
          settingsErrors={[
            {
              file: 'settings.json',
              path: 'permissions.allow',
              message: 'Invalid rule',
            },
          ]}
        />
      </AppStateProvider>,
    )
    inst.flush()
    expect(collectAllNotifTexts()).toEqual([])

    // Transitioning MCP to 'connected', IDE to disconnected, adding a NEW distinct settings error,
    // plugin installation transition, and rate-limit fallback activation MUST emit cleanly!
    store.setState(prev => ({
      ...prev,
      plugins: {
        ...prev.plugins,
        installationStatus: {
          marketplaces: [],
          plugins: [{ id: 'plug-1', name: 'lint-helper', status: 'installed' }],
        },
      },
    }))

    inst.rerender(
      <AppStateProvider store={store}>
        <HealthHarness
          {...baseProps}
          mcpState="connected"
          ideConnected={false}
          settingsErrors={[
            ...baseProps.settingsErrors,
            { file: 'settings.json', path: 'model', message: 'Expected string' },
          ]}
          rateStatus="allowed_warning"
          fallbackModel="sonnet-fast"
        />
      </AppStateProvider>,
    )
    inst.flush()

    const transitionTexts = collectAllNotifTexts()
    expect(transitionTexts.some(t => t.includes('MCP server "github" reconnected'))).toBe(true)
    expect(transitionTexts.some(t => t.includes('Disconnected from VS Code'))).toBe(true)
    expect(transitionTexts.some(t => t.includes('model: Expected string'))).toBe(true)
    expect(transitionTexts.some(t => t.includes('Plugin "lint-helper" installed'))).toBe(true)
    expect(transitionTexts.some(t => t.includes('90% of your session limit'))).toBe(true)
    expect(transitionTexts.some(t => t.includes('switched to fallback model (sonnet-fast)'))).toBe(true)

    inst.unmount()

    // Also verify composed useSubsystemHealthNotifications mounts cleanly
    const store2 = createAppStateStore()
    function ComposedProbe() {
      useSubsystemHealthNotifications()
      return <Text>composed-ok</Text>
    }
    const snap = renderToScreenSnapshot(
      <AppStateProvider store={store2}>
        <ComposedProbe />
      </AppStateProvider>,
      { columns: 40 },
    )
    expect(snap.plain).toContain('composed-ok')
  })

  test('Split-pane DiffDialog loads unstaged & staged git diffs, displays status/counts, scrolls lines/hunks, and toggles staged mode', async () => {
    const repoDir = join(tempRoot, 'diff-repo')
    rmSync(repoDir, { recursive: true, force: true })
    mkdtempSync(join(tempRoot, 'marker-'))
    execFileSync(gitExe(), ['init', '-b', 'main', repoDir], {
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    initTempGitRepo(repoDir)

    // Stage a new file (Added 'A') and leave an unstaged modification ('M') in app.ts
    writeFileSync(join(repoDir, 'added.ts'), 'export const added = true\n', 'utf8')
    execFileSync(gitExe(), ['add', 'added.ts'], { cwd: repoDir })
    writeFileSync(
      join(repoDir, 'app.ts'),
      'export const a = 10\nexport const b = 2\nexport const c = 3\n',
      'utf8',
    )

    const unstaged = loadGitDiffFiles(repoDir, 'unstaged')
    expect(unstaged).toHaveLength(1)
    expect(unstaged[0]?.filePath).toBe('app.ts')
    expect(unstaged[0]?.status).toBe('M')
    expect(unstaged[0]?.added).toBe(2)
    expect(unstaged[0]?.removed).toBe(1)

    const staged = loadGitDiffFiles(repoDir, 'staged')
    expect(staged).toHaveLength(1)
    expect(staged[0]?.filePath).toBe('added.ts')
    expect(staged[0]?.status).toBe('A')
    expect(staged[0]?.added).toBe(1)
    expect(staged[0]?.removed).toBe(0)

    // Test interactive split-pane navigation, vertical scrolling, and 's' staged toggle
    const longHunkLines = [
      '@@ -1,4 +1,12 @@',
      ' line-1',
      '-old-line-2',
      '+new-line-2',
      ...Array.from({ length: 10 }, (_, idx) => `+extra-line-${idx + 1}`),
      '@@ -25,2 +33,3 @@',
      ' second-hunk-context',
      '+second-hunk-addition',
    ]
    const syntheticFiles: DiffFileEntry[] = [
      { filePath: 'src/alpha.ts', diffLines: longHunkLines },
      {
        filePath: 'src/deleted.ts',
        diffLines: ['deleted file mode 100644', '@@ -1,2 +0,0 @@', '-gone1', '-gone2'],
      },
    ]
    expect(summarizeDiffLines(syntheticFiles[1]!.diffLines)).toEqual({
      status: 'D',
      added: 0,
      removed: 2,
    })
    expect(
      parseGitDiffOutput(
        'diff --git a/old.ts b/new.ts\nsimilarity index 95%\nrename from old.ts\nrename to new.ts\n@@ -1 +1 @@\n-a\n+b\n',
      )[0]?.status,
    ).toBe('R')

    const { stdout, stdin } = createStreams(104, 28)
    let closed = false

    const inst = render(
      <ThemeProvider initialTheme="dark">
        <DiffDialog
          files={syntheticFiles}
          stagedFiles={staged}
          maxVisibleLines={6}
          onClose={() => {
            closed = true
          }}
        />
      </ThemeProvider>,
      { stdout, stdin },
    )

    const getScreen = () => inst.ink.getPlainScreenLines().join('\n')
    expect(getScreen()).toContain('[Unstaged]')
    expect(getScreen()).toContain('src/alpha.ts')
    expect(getScreen()).toContain('src/deleted.ts')
    expect(getScreen()).toContain('@@ -1,4 +1,12 @@')
    expect(getScreen()).not.toContain('second-hunk-addition')

    // Jump to next hunk via Right arrow -> reveals second hunk
    stdin.write('\x1b[C')
    inst.flush()
    expect(getScreen()).toContain('@@ -25,2 +33,3 @@')
    expect(getScreen()).toContain('second-hunk-addition')

    // Down arrow switches to second file ('src/deleted.ts')
    stdin.write('\x1b[B')
    inst.flush()
    expect(getScreen()).toContain('-gone1')

    // Press 's' to toggle to Staged mode -> shows 'added.ts'
    stdin.write('s')
    inst.flush()
    expect(getScreen()).toContain('[Staged]')
    expect(getScreen()).toContain('added.ts')
    expect(getScreen()).toContain('+export const added = true')

    // Press Escape to close
    stdin.write('\x1b')
    await waitFor(() => {
      inst.flush()
      return closed
    })
    expect(closed).toBe(true)

    inst.unmount()
  })

  test('truncateShellOutputLines, formatElapsedDuration, and ShellProgressMessage collapse and expand output cleanly', () => {
    expect(formatElapsedDuration(420)).toBe('420ms')
    expect(formatElapsedDuration(3450)).toBe('3.5s')
    expect(formatElapsedDuration(125_000)).toBe('2m 5s')
    expect(formatElapsedDuration(3_720_000)).toBe('1h 2m')

    const tenLines = Array.from({ length: 10 }, (_, i) => `output-row-${i + 1}`)
    const truncated = truncateShellOutputLines(tenLines, 4)
    expect(truncated).toEqual({
      head: ['output-row-1', 'output-row-2'],
      hiddenCount: 6,
      tail: ['output-row-9', 'output-row-10'],
    })
    expect(truncateShellOutputLines(['only-1', 'only-2'], 4)).toEqual({
      head: ['only-1', 'only-2'],
      hiddenCount: 0,
      tail: [],
    })

    const { stdout, stdin } = createStreams(90, 25)
    let toggleFn!: () => void

    function ShellDemo() {
      const { toggleExpanded } = useExpandShellOutput()
      toggleFn = toggleExpanded
      return (
        <ShellProgressMessage
          command="bun test"
          lines={[
            ...tenLines.slice(0, 9),
            { text: 'stderr-final-warning', isStderr: true },
          ]}
          startTimeMs={1_000}
          endTimeMs={3_500}
          isRunning={false}
          exitCode={1}
          maxCollapsedLines={4}
        />
      )
    }

    const inst = render(
      <ThemeProvider initialTheme="dark">
        <ExpandShellOutputProvider initialExpanded={false}>
          <ShellDemo />
        </ExpandShellOutputProvider>
      </ThemeProvider>,
      { stdout, stdin },
    )

    const collapsedScreen = inst.ink.getPlainScreenLines().join('\n')
    expect(collapsedScreen).toContain('$ bun test')
    expect(collapsedScreen).toContain('2.5s')
    expect(collapsedScreen).toContain('(exit 1)')
    expect(collapsedScreen).toContain('output-row-1')
    expect(collapsedScreen).toContain('stderr-final-warning')
    expect(collapsedScreen).toContain('… 6 lines hidden (expand to view all)')
    expect(collapsedScreen).not.toContain('output-row-5')

    // Toggle expanded -> all 10 lines become visible and hidden notice disappears
    toggleFn()
    inst.flush()
    const expandedScreen = inst.ink.getPlainScreenLines().join('\n')
    expect(expandedScreen).not.toContain('lines hidden (expand to view all)')
    expect(expandedScreen).toContain('output-row-5')
    expect(expandedScreen).toContain('output-row-6')

    inst.unmount()
  })

  test('inspectWorktreeDirtyState and WorktreeExitDialog warn on uncommitted changes and emit keep/remove/cancel decisions', async () => {
    const wtDir = join(tempRoot, 'wt-repo')
    execFileSync(gitExe(), ['init', '-b', 'worktree-feature', wtDir], {
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    execFileSync(gitExe(), ['config', 'user.email', 'test@example.com'], {
      cwd: wtDir,
    })
    execFileSync(gitExe(), ['config', 'user.name', 'Test User'], { cwd: wtDir })
    execFileSync(gitExe(), ['config', 'commit.gpgsign', 'false'], { cwd: wtDir })
    writeFileSync(join(wtDir, 'index.ts'), 'export const ok = true\n', 'utf8')
    execFileSync(gitExe(), ['add', 'index.ts'], { cwd: wtDir })
    execFileSync(gitExe(), ['commit', '-m', 'init wt'], { cwd: wtDir })

    // Clean state
    expect(inspectWorktreeDirtyState(wtDir)).toEqual({
      hasUncommittedChanges: false,
      changedFileCount: 0,
      branchName: 'worktree-feature',
    })

    // Introduce 2 uncommitted changes (1 modified, 1 untracked)
    writeFileSync(join(wtDir, 'index.ts'), 'export const ok = false\n', 'utf8')
    writeFileSync(join(wtDir, 'draft.ts'), 'export const draft = 1\n', 'utf8')

    const dirty = inspectWorktreeDirtyState(wtDir)
    expect(dirty).toEqual({
      hasUncommittedChanges: true,
      changedFileCount: 2,
      branchName: 'worktree-feature',
    })

    const { stdout, stdin } = createStreams(96, 22)
    const decisions: WorktreeExitAction[] = []

    const inst = render(
      <ThemeProvider initialTheme="dark">
        <WorktreeExitDialog
          worktreePath={wtDir}
          onDecision={action => decisions.push(action)}
        />
      </ThemeProvider>,
      { stdout, stdin },
    )

    const screen = inst.ink.getPlainScreenLines().join('\n')
    expect(screen).toContain('Warning: 2 uncommitted changes detected')
    expect(screen).toContain('worktree-feature')
    expect(screen).toContain('Remove worktree (discard uncommitted changes)')

    // Default focus is 'keep' -> Enter emits 'keep'
    stdin.write('\r')
    inst.flush()
    expect(decisions).toEqual(['keep'])

    // Move Down to 'remove' -> Enter emits 'remove'
    stdin.write('\x1b[B\r')
    inst.flush()
    expect(decisions).toEqual(['keep', 'remove'])

    // Escape emits 'cancel'
    stdin.write('\x1b')
    await waitFor(() => {
      inst.flush()
      return decisions.length === 3
    })
    expect(decisions).toEqual(['keep', 'remove', 'cancel'])

    inst.unmount()
  })

  test('LanguagePicker renders SUPPORTED_LANGUAGES, persists selected language to userSettings, and updates AppState', async () => {
    expect(SUPPORTED_LANGUAGES.length).toBeGreaterThanOrEqual(10)
    expect(SUPPORTED_LANGUAGES.some(l => l.code === 'en')).toBe(true)
    expect(SUPPORTED_LANGUAGES.some(l => l.code === 'ja')).toBe(true)

    const store = createAppStateStore()
    const { stdout, stdin } = createStreams(86, 24)
    let selectedLang = ''
    let cancelled = false

    const inst = render(
      <AppStateProvider store={store}>
        <ThemeProvider initialTheme="dark">
          <LanguagePicker
            currentLanguage="de"
            onSelect={code => {
              selectedLang = code
            }}
            onCancel={() => {
              cancelled = true
            }}
          />
        </ThemeProvider>
      </AppStateProvider>,
      { stdout, stdin },
    )

    const screen = inst.ink.getPlainScreenLines().join('\n')
    expect(screen).toContain('Select Preferred Language')
    expect(screen).toContain('German (Deutsch)')
    expect(screen).toContain('Japanese (日本語)')

    // Default focus starts on 'de' (index 3); move Down once to 'ja' (index 4) and press Enter
    stdin.write('\x1b[B\r')
    inst.flush()

    expect(selectedLang).toBe('ja')
    expect(store.getState().settings.language).toBe('ja')

    const userSettingsFile = join(
      process.env.COPILOT_CONFIG_DIR!,
      'settings.json',
    )
    const persistedUserSettings = JSON.parse(
      readFileSync(userSettingsFile, 'utf8'),
    ) as { language?: string }
    expect(persistedUserSettings.language).toBe('ja')

    // Escape invokes onCancel
    stdin.write('\x1b')
    await waitFor(() => {
      inst.flush()
      return cancelled
    })
    expect(cancelled).toBe(true)

    inst.unmount()
  })
})
