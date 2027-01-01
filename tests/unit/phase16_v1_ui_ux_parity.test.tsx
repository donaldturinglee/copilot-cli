import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { writeFileSync } from 'fs'
import { mkdirSync, mkdtempSync, rmSync } from 'fs'
import { homedir, tmpdir } from 'os'
import { join } from 'path'
import React from 'react'
import { PassThrough } from 'stream'
import {
  getSessionTrustAccepted,
  resetStateForTests,
  setChromeFlagOverride,
  setCwdState,
  setIsInteractive,
  setOriginalCwd,
} from '../../src/bootstrap/state.js'
import { getAllCommands, getCommandByName } from '../../src/commands.js'
import { buildDesktopHandoffDeepLink } from '../../src/commands/desktop/index.js'
import { passesCommand } from '../../src/commands/passes/index.js'
import { isBridgeSafeCommand } from '../../src/commands/registry.js'
import { call as callRewind } from '../../src/commands/rewind/rewind.js'
import { AddWorkspaceDirectoryDialog } from '../../src/components/add_directory_dialog.js'
import { AgentsMenu } from '../../src/components/agents/agents_menu.js'
import { App } from '../../src/components/app.js'
import { ApproveApiKey } from '../../src/components/approve_api_key.js'
import { BtwSideQuestion } from '../../src/components/btw_side_question.js'
import { ClaudeInChromeOnboarding } from '../../src/components/claude_in_chrome_onboarding.js'
import { ContextVisualization } from '../../src/components/context_visualization.js'
import {
  CopyPicker,
  extractCodeBlocksFromMarkdown,
} from '../../src/components/copy_picker.js'
import { EffortPicker } from '../../src/components/effort_picker.js'
import { FastModePicker } from '../../src/components/fast_mode_picker.js'
import { SettingsPane } from '../../src/components/settings/settings_pane.js'
import { Stats } from '../../src/components/stats.js'
import { analyzeContextBreakdown } from '../../src/utilities/analyze_context.js'
import { computeSessionStats } from '../../src/utilities/stats.js'
import { Select } from '../../src/components/custom_select/select.js'
import { SelectInputOption } from '../../src/components/custom_select/select_input_option.js'
import { SelectMulti } from '../../src/components/custom_select/select_multi.js'
import { Dialog } from '../../src/components/design_system/dialog.js'
import { Divider } from '../../src/components/design_system/divider.js'
import { ExportDialog } from '../../src/components/export_dialog.js'
import { CollapsedReadSearchView } from '../../src/components/messages/collapsed_read_search_view.js'
import { ToolResultMessageView } from '../../src/components/messages/tool_result_message_view.js'
import { parseChord } from '../../src/keybindings/parser.js'
import { createKeybindingsTemplate } from '../../src/keybindings/template.js'
import { renderMcpToolResultMessage } from '../../src/tools/mcp_tool/ui.js'
import { FuzzyPicker } from '../../src/components/design_system/fuzzy_picker.js'
import { Tab, Tabs } from '../../src/components/design_system/tabs.js'
import { ThemedBox } from '../../src/components/design_system/themed_box.js'
import { ThemedText } from '../../src/components/design_system/themed_text.js'
import { DiffDialog } from '../../src/components/diff/diff_dialog.js'
import { GlobalSearchDialog } from '../../src/components/global_search_dialog.js'
import { HelpDialog } from '../../src/components/help_v2/help_dialog.js'
import { HighlightedCode } from '../../src/components/highlighted_code.js'
import { FileEditToolDiff } from '../../src/components/file_edit_tool_diff.js'
import { PromptInputFooterLeftSide } from '../../src/components/prompt_input/prompt_input_footer_left_side.js'
import { useKeybinding } from '../../src/keybindings/use_keybinding.js'
import { getTheme } from '../../src/utilities/theme.js'
import { HistorySearchDialog } from '../../src/components/history_search_dialog.js'
import { IdeAutoConnectDialog } from '../../src/components/ide_auto_connect_dialog.js'
import { IdeOnboardingDialog } from '../../src/components/ide_onboarding_dialog.js'
import { LogoV2 } from '../../src/components/logo_v2.js'
import { Clawd } from '../../src/components/logo_v2/clawd.js'
import { WelcomeV2 } from '../../src/components/logo_v2/welcome_v2.js'
import { ManagedSettingsSecurityDialog } from '../../src/components/managed_settings_security_dialog/managed_settings_security_dialog.js'
import { Markdown } from '../../src/components/markdown.js'
import { ElicitationDialog } from '../../src/components/mcp/elicitation_dialog.js'
import { MCPListPanel } from '../../src/components/mcp/mcp_list_panel.js'
import { MessageResponse } from '../../src/components/message_response.js'
import { MessageSelector } from '../../src/components/message_selector.js'
import { Messages } from '../../src/components/messages.js'
import { AdvisorMessageView } from '../../src/components/messages/advisor_message_view.js'
import { ModelPicker } from '../../src/components/model_picker.js'
import { Onboarding } from '../../src/components/onboarding.js'
import { AskUserQuestionDialog } from '../../src/components/permissions/ask_user_question_dialog.js'
import { BashPermissionDialog } from '../../src/components/permissions/bash_permission_dialog.js'
import { ComputerUseApprovalDialog } from '../../src/components/permissions/computer_use_approval_dialog.js'
import { FileEditPermissionDialog } from '../../src/components/permissions/file_edit_permission_dialog.js'
import { FileWritePermissionDialog } from '../../src/components/permissions/file_write_permission_dialog.js'
import { buildAlwaysAllowRuleForTool } from '../../src/components/permissions/permission_persistence.js'
import { PermissionRequest } from '../../src/components/permissions/permission_request.js'
import { PermissionsManagerDialog } from '../../src/components/permissions/rules/permissions_manager_dialog.js'
import type {
  InteractivePermissionRequest,
  PermissionDialogResolution,
} from '../../src/components/permissions/types.js'
import { WorkerPendingPermission } from '../../src/components/permissions/worker_pending_permission.js'
import { PromptInput } from '../../src/components/prompt_input/prompt_input.js'
import { QuickOpenDialog } from '../../src/components/quick_open_dialog.js'
import { SearchBox } from '../../src/components/search_box.js'
import { ConfigDialog } from '../../src/components/settings/config_dialog.js'
import { OutputLine } from '../../src/components/shell/output_line.js'
import { SkillsMenu } from '../../src/components/skills/skills_menu.js'
import { Spinner } from '../../src/components/spinner.js'
import { StructuredDiff } from '../../src/components/structured_diff.js'
import { TaskListV2 } from '../../src/components/task_list_v2.js'
import { getRemoteTaskSessionUrl } from '../../src/components/tasks/remote_session_detail_dialog.js'
import { TeleportError } from '../../src/components/teleport_error.js'
import { TeleportRepoMismatchDialog } from '../../src/components/teleport_repo_mismatch_dialog.js'
import { TeleportStash } from '../../src/components/teleport_stash.js'
import { TextInput } from '../../src/components/text_input.js'
import { ThemePicker } from '../../src/components/theme_picker.js'
import { TrustDialog } from '../../src/components/trust_dialog.js'
import { useWizard } from '../../src/components/wizard/use_wizard.js'
import { WizardDialogLayout } from '../../src/components/wizard/wizard_dialog_layout.js'
import { WizardProvider } from '../../src/components/wizard/wizard_provider.js'
import { WorkflowMultiselectDialog } from '../../src/components/workflow_multiselect_dialog.js'
import { Doctor } from '../../src/screens/doctor.js'
import { ResumeConversation } from '../../src/screens/resume_conversation.js'
import { createAssistantMessage, createUserMessage } from '../../src/utilities/messages.js'
import { FileSuggestionEngine } from '../../src/utilities/suggestions/file_suggestions.js'
import { render } from '../../src/ink/root.js'
import {
  createSelectionState,
  getSelectedText,
  startSelection,
  updateSelection,
} from '../../src/ink/selection.js'
import { productionDeps } from '../../src/query/deps.js'
import { REPL } from '../../src/screens/repl.js'
import { createAppStateStore } from '../../src/state/app_state_store.js'
import { resetTestConfigForTesting } from '../../src/utilities/config.js'
import { getClaudeConfigHomeDir } from '../../src/utilities/env_utils.js'
import { resetProviderOverridesForTesting } from '../../src/utilities/model/providers.js'
import { getPlanFilePath } from '../../src/utilities/plans.js'
import { resetSettingsCache } from '../../src/utilities/settings/settings_cache.js'
import { renderToScreenSnapshot } from '../../src/utilities/static_render.js'
import { ExitPlanModeV2Tool } from '../../src/tools/exit_plan_mode_tool/exit_plan_mode_v2_tool.js'
import { getEmptyToolPermissionContext } from '../../src/types/permissions.js'

function createStreams(columns = 110, rows = 34) {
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

async function waitFor(
  predicate: () => boolean,
  getDebug?: () => string,
  timeoutMs = 2000,
): Promise<void> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return
    await new Promise(r => setTimeout(r, 15))
  }
  const snap = getDebug ? `\n--- SCREEN ---\n${getDebug()}\n--------------` : ''
  throw new Error(`Timed out after ${timeoutMs}ms${snap}`)
}

describe('Phase 16 — 1:1 copilot-cli-v1 UI/UX Parity Suite', () => {
  let workDir: string
  let configDir: string
  const savedConfigDir = process.env.COPILOT_CONFIG_DIR

  beforeEach(() => {
    workDir = mkdtempSync(join(tmpdir(), 'copilot-v1-ui-'))
    configDir = mkdtempSync(join(tmpdir(), 'copilot-v1-cfg-'))
    process.env.COPILOT_CONFIG_DIR = configDir
    getClaudeConfigHomeDir.cache.clear?.()
    resetTestConfigForTesting()
    resetStateForTests()
    resetSettingsCache()
    resetProviderOverridesForTesting()
    setIsInteractive(true)
    setOriginalCwd(workDir)
    setCwdState(workDir)
  })

  afterEach(() => {
    resetTestConfigForTesting()
    resetProviderOverridesForTesting()
    resetSettingsCache()
    resetStateForTests()
    if (savedConfigDir === undefined) delete process.env.COPILOT_CONFIG_DIR
    else process.env.COPILOT_CONFIG_DIR = savedConfigDir
    getClaudeConfigHomeDir.cache.clear?.()
    rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    rmSync(configDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  test('1. Ink borderText embeds title in top border and dashed borderStyle renders horizontal dashed rules', () => {
    const s = createStreams(60, 12)
    const inst = render(
      <App>
        <ThemedBox flexDirection="column" gap={1}>
          <ThemedBox
            borderStyle="round"
            borderColor="claude"
            width={44}
            borderText={{
              content: ' Copilot CLI v0.1.0 ',
              position: 'top',
              align: 'start',
              offset: 3,
            }}
          >
            <ThemedText>Body</ThemedText>
          </ThemedBox>
          <ThemedBox
            borderStyle="dashed"
            borderColor="subtle"
            borderLeft={false}
            borderRight={false}
            width={30}
          >
            <ThemedText>Dashed preview</ThemedText>
          </ThemedBox>
        </ThemedBox>
      </App>,
      s,
    )
    const plain = inst.ink.getPlainScreenLines().join('\n')
    expect(plain).toContain('╭─── Copilot CLI v0.1.0 ')
    expect(plain).toContain('╌╌╌╌╌╌╌╌╌╌')
    inst.unmount()
  })

  test('2. LogoV2 renders 2-panel horizontal card with Clawd pixel mascot, Copilot CLI border title, multi-vendor label & FeedColumn, plus CondensedLogo', () => {
    // Wide 2-panel horizontal LogoV2
    const wide = createStreams(110, 20)
    const wideInst = render(
      <App>
        <LogoV2
          version="0.2.0"
          model="ollama:qwen2.5-coder:7b"
          cwd={workDir}
          activities={[]}
        />
      </App>,
      wide,
    )
    const wideScreen = wideInst.ink.getPlainScreenLines().join('\n')
    expect(wideScreen).toContain('Copilot CLI v0.2.0')
    expect(wideScreen).toContain('Welcome to Copilot CLI!')
    expect(wideScreen).toContain('▛███▜') // Clawd eyes/forehead row
    expect(wideScreen).toContain('█████') // Clawd body row
    expect(wideScreen).toContain('▘▘ ▝▝') // Clawd feet row
    expect(wideScreen).toContain('qwen2.5-coder:7b · Ollama (Local)')
    expect(wideScreen).toContain('Tips for getting started')
    expect(wideScreen).toContain('Recent activity')
    expect(wideScreen).not.toContain('guest passes')
    wideInst.unmount()

    // Clawd poses & Apple_Terminal fallback
    const poseStreams = createStreams(40, 10)
    const poseInst = render(
      <App>
        <Clawd pose="arms-up" />
        <Clawd pose="look-left" terminal="Apple_Terminal" />
      </App>,
      poseStreams,
    )
    const poseText = poseInst.ink.getPlainScreenLines().join('\n')
    expect(poseText).toContain('▗▟▛███▜▙▖')
    expect(poseText).toContain('▘   ▘')
    poseInst.unmount()

    // CondensedLogo when compact={true}
    const cond = createStreams(90, 10)
    const condInst = render(
      <App>
        <LogoV2
          version="0.2.0"
          model="openai:gpt-4.1"
          cwd={workDir}
          compact={true}
        />
      </App>,
      cond,
    )
    const condScreen = condInst.ink.getPlainScreenLines().join('\n')
    expect(condScreen).toContain('Copilot CLI v0.2.0')
    expect(condScreen).toContain('gpt-4.1 · OpenAI API')
    expect(condScreen).toContain('▛███▜')
    condInst.unmount()
  })

  test('3. WelcomeV2 starry pixel landscape and Onboarding ThemePicker dashed diff preview + Security notes flow', async () => {
    const s = createStreams(96, 36)
    let finishedTheme: string | null = null
    const inst = render(
      <App>
        <Onboarding
          persist={false}
          onComplete={t => {
            finishedTheme = t
          }}
        />
      </App>,
      s,
    )
    inst.flush()
    const screen = () => inst.ink.getPlainScreenLines().join('\n')

    // Step 1: WelcomeV2 pixel landscape + ThemePicker with live dashed diff preview
    expect(screen()).toContain('Welcome to Copilot CLI')
    expect(screen()).toContain('██▄█████▄██')
    expect(screen()).toContain('Choose the text style that looks best with your terminal')
    expect(screen()).toContain('Hello, Copilot!')
    expect(screen()).toContain('╌╌╌╌╌╌')

    // Press Enter to confirm theme -> advances to Security notes step
    s.stdin.write('\r')
    await waitFor(() => {
      inst.flush()
      return screen().includes('Security notes:')
    }, screen)
    expect(screen()).toContain('Copilot can make mistakes')

    // Press Enter on Security notes -> completes Onboarding
    s.stdin.write('\r')
    await waitFor(() => finishedTheme !== null)
    expect(finishedTheme as string | null).toBe('dark')
    inst.unmount()

    // Direct light-theme WelcomeV2 rendering check
    const lightS = createStreams(80, 24)
    const lightInst = render(
      <App initialTheme="light">
        <WelcomeV2 version="1.0.0" />
      </App>,
      lightS,
    )
    expect(lightInst.ink.getPlainScreenLines().join('\n')).toContain(
      'Welcome to Copilot CLI v1.0.0',
    )
    lightInst.unmount()
  })

  test('4. PromptInput renders top/bottom horizontal dividers, ? toggles 3-column PromptInputHelpMenu, Shift+Tab cycles ⏵⏵/⏸ mode indicators, and custom Ctrl+K/Ctrl+T overlays are absent', async () => {
    const { stdout, stdin } = createStreams(110, 32)
    const store = createAppStateStore()
    store.setState(prev => ({ ...prev, fastMode: true }))

    const inst = render(
      <App store={store}>
        <REPL
          cwd={workDir}
          fullscreen={false}
          queryDeps={productionDeps()}
          historyPath={join(workDir, 'hist.jsonl')}
          skipHooks={true}
        />
      </App>,
      { stdout, stdin },
    )
    inst.flush()
    const screen = () => inst.ink.getPlainScreenLines().join('\n')

    // Idle footer shows `? for shortcuts` and top-right border embeds `↯ /fast`
    expect(screen()).toContain('? for shortcuts')
    expect(screen()).toContain('↯ /fast')

    // Pressing `?` on empty input toggles 3-column PromptInputHelpMenu without inserting `?`
    stdin.write('?')
    await waitFor(() => {
      inst.flush()
      return (
        screen().includes('! for bash mode') &&
        screen().includes('double tap esc to clear input') &&
        screen().includes('to edit in $EDITOR')
      )
    }, screen)

    // Pressing `?` again closes help menu back to `? for shortcuts`
    stdin.write('?')
    await waitFor(() => {
      inst.flush()
      return (
        !screen().includes('double tap esc to clear input') &&
        screen().includes('? for shortcuts')
      )
    }, screen)

    // Shift+Tab (\x1b[Z) cycles default -> acceptEdits (`⏵⏵ accept edits on`) -> plan (`⏸ plan mode on`)
    stdin.write('\x1b[Z')
    await waitFor(() => {
      inst.flush()
      return screen().includes('⏵⏵ accept edits on')
    }, screen)

    stdin.write('\x1b[Z')
    await waitFor(() => {
      inst.flush()
      return screen().includes('⏸ plan mode on')
    }, screen)

    // Custom Ctrl+K Command Palette & Ctrl+T Workspace Drawer are NOT present
    stdin.write('\x0b')
    stdin.write('\x14')
    inst.flush()
    expect(screen()).not.toContain('Command Palette')
    expect(screen()).not.toContain('Workspace Drawer')

    inst.unmount()
  })

  test('5. Spinner renders v1 RGB GlimmerMessage, thinking status byline, and indented ⎿ Tip row', () => {
    const s = createStreams(100, 12)
    const inst = render(
      <App>
        <Spinner
          mode="responding"
          message="Synthesizing…"
          startTimeMs={1000}
          lastActivityAtMs={4500}
          nowMs={5000}
          tokenCount={128}
          thinkingStatus={3200}
          tip="Use /compact when context grows large"
        />
      </App>,
      s,
    )
    const text = inst.ink.getPlainScreenLines().join('\n')
    expect(text).toContain('Synthesizing…')
    expect(text).toContain('(4s · ↓ 128 tokens · thought for 3s)')
    expect(text).toContain('⎿  Tip: Use /compact when context grows large')
    inst.unmount()
  })

  test('6. MessageResponse deduplicates nested ⎿ prefixes with NoSelect and FileEditPermissionDialog renders v1 top-rule PermissionDialog', () => {
    // 1. Nested MessageResponse renders single ⎿ and excludes ⎿ from drag-selection copy
    const mSnap = renderToScreenSnapshot(
      <App>
        <MessageResponse>
          <MessageResponse>
            <ThemedText>Read 42 lines</ThemedText>
          </MessageResponse>
        </MessageResponse>
      </App>,
      { columns: 60, rows: 8 },
    )
    expect(mSnap.plain.split('⎿').length - 1).toBe(1)

    const sel = createSelectionState()
    startSelection(sel, 0, 0)
    updateSelection(sel, 40, 1)
    const copied = getSelectedText(sel, mSnap.screen)
    expect(copied).toContain('Read 42 lines')
    expect(copied).not.toContain('⎿')

    // 2. Top-rule FileEditPermissionDialog
    const pStreams = createStreams(90, 20)
    const fakeReq = {
      id: 'perm-v1-1',
      toolName: 'Edit',
      input: {
        file_path: join(workDir, 'app.ts'),
        old_string: 'const a = 1',
        new_string: 'const a = 2',
      },
      askDecision: {
        behavior: 'ask',
        message: 'Confirm edit',
      },
      toolUseId: 'tu-v1-1',
    } as unknown as InteractivePermissionRequest

    const pInst = render(
      <App>
        <FileEditPermissionDialog
          request={fakeReq}
          width={86}
          onResolve={() => {}}
        />
      </App>,
      pStreams,
    )
    const pScreen = pInst.ink.getPlainScreenLines().join('\n')
    expect(pScreen).toContain('Edit file: app.ts')
    expect(pScreen).toContain('Do you want to make this edit to app.ts?')
    expect(pScreen).toContain('Yes, always allow Edit tool')
    // Top rule present (─), no bottom box corner (╰)
    expect(pScreen).toContain('────')
    expect(pScreen).not.toContain('╰')
    pInst.unmount()
  })

  test('7. Dialog renders v1 top-rule Pane chrome and protects dynamically mounted TextInput from single-key "n" cancellation', async () => {
    const s = createStreams(80, 18)
    let cancelled = 0
    let latestDraft = ''

    function DynamicFormDialog() {
      const [showInput, setShowInput] = React.useState(false)
      const [draft, setDraft] = React.useState('')
      return (
        <Dialog
          title="Dynamic Rule Form"
          subtitle="Step-mounted TextInput test"
          onCancel={() => {
            cancelled++
          }}
        >
          {showInput ? (
            <TextInput
              value={draft}
              onChange={v => {
                setDraft(v)
                latestDraft = v
              }}
            />
          ) : (
            <ThemedText>
              Press button:{' '}
              {(() => {
                setTimeout(() => setShowInput(true), 5)
                return 'mounting'
              })()}
            </ThemedText>
          )}
        </Dialog>
      )
    }

    const inst = render(
      <App>
        <DynamicFormDialog />
      </App>,
      s,
    )

    const initialPlain = inst.ink.getPlainScreenLines().join('\n')
    expect(initialPlain).toContain('────')
    expect(initialPlain).not.toContain('╭')
    expect(initialPlain).not.toContain('╰')

    // Wait for dynamic TextInput mount AFTER Dialog already mounted
    await new Promise(r => setTimeout(r, 25))
    inst.flush()

    // Type "npm run build" (contains multiple 'n' characters!)
    s.stdin.write('npm run')
    inst.flush()
    expect(cancelled).toBe(0)
    expect(latestDraft).toBe('npm run')

    // Escape still cancels cleanly (wait for ESC disambiguation timer)
    s.stdin.write('\x1b')
    await waitFor(() => {
      inst.flush()
      return cancelled === 1
    })
    expect(cancelled).toBe(1)

    inst.unmount()
  })

  test('8. REPL wires slash typeahead Enter completion, double-Esc input clear, Alt+P ModelPicker, Ctrl+T tasks toggle, Ctrl+C/D exit confirmation, and hides PromptInput behind active modals', async () => {
    const s = createStreams(100, 32)
    const store = createAppStateStore()
    let exited = false

    const inst = render(
      <App store={store}>
        <REPL
          cwd={workDir}
          fullscreen={false}
          skipHooks={true}
          queryDeps={productionDeps()}
          onExit={() => {
            exited = true
          }}
        />
      </App>,
      s,
    )

    const screen = () => {
      inst.flush()
      return inst.ink.getPlainScreenLines().join('\n')
    }

    await waitFor(() => screen().includes('Welcome to Copilot CLI'), screen)

    // 1. Partial `/doc` + Enter accepts `/doctor` suggestion and opens Doctor modal (hiding `? for shortcuts` prompt footer)
    s.stdin.write('/doc')
    await waitFor(() => screen().includes('/doctor'), screen)
    s.stdin.write('\r')
    await waitFor(
      () =>
        screen().includes('Everything looks healthy!') &&
        !screen().includes('? for shortcuts'),
      screen,
    )
    // Close Doctor with Esc -> PromptInput returns
    s.stdin.write('\x1b')
    await waitFor(() => screen().includes('? for shortcuts'), screen)

    // 2. Non-empty input + double-tap Esc clears draft, and Ctrl+_ undoes it
    s.stdin.write('draft message')
    await waitFor(() => screen().includes('draft message'), screen)
    s.stdin.write('\x1b')
    s.stdin.write('\x1b')
    await waitFor(() => !screen().includes('draft message'), screen)
    // Ctrl+_ (\x1f) restores cleared draft!
    s.stdin.write('\x1f')
    await waitFor(() => screen().includes('draft message'), screen)
    // Clear again via double-Esc
    s.stdin.write('\x1b')
    s.stdin.write('\x1b')
    await waitFor(() => !screen().includes('draft message'), screen)

    // 3. Alt+P (\x1bp) opens ModelPicker modal and hides PromptInput
    s.stdin.write('\x1bp')
    await waitFor(
      () =>
        screen().includes('Claude Sonnet 4.6') &&
        !screen().includes('? for shortcuts'),
      screen,
    )
    s.stdin.write('\x1b')
    await waitFor(() => screen().includes('? for shortcuts'), screen)

    // 4. Ctrl+T (\x14) toggles expandedView ('none' -> 'tasks' -> 'none')
    expect(store.getState().expandedView).toBe('none')
    s.stdin.write('\x14')
    inst.flush()
    expect(store.getState().expandedView).toBe('tasks')
    s.stdin.write('\x14')
    inst.flush()
    expect(store.getState().expandedView).toBe('none')

    // 5. Double-press Ctrl+D (\x04) shows confirmation hint on first press and exits on second press
    s.stdin.write('\x04')
    await waitFor(
      () => screen().includes('Press Ctrl-D again to exit'),
      screen,
    )
    expect(exited).toBe(false)
    s.stdin.write('\x04')
    await waitFor(() => exited, screen)
    expect(exited).toBe(true)

    inst.unmount()
  })

  test('9. All remaining permission dialogs render top-rule PermissionDialog chrome and secondary dialogs have zero 1P claude.ai strings', () => {
    const toolCases: Array<[string, Record<string, unknown>]> = [
      ['ExitPlanMode', { plan: '1. Audit\n2. Fix' }],
      ['WebFetch', { url: 'https://example.com' }],
      ['Skill', { skill: 'deploy' }],
      ['Read', { file_path: '/etc/hosts' }],
      ['NotebookEdit', { notebook_path: 'demo.ipynb', edit_mode: 'replace' }],
      ['PowerShell', { command: 'Get-Location' }],
      ['Bash', { command: 'sed -i "s/a/b/g" demo.ts' }],
      [
        'AskUserQuestion',
        {
          questions: [
            {
              question: 'Proceed?',
              options: [{ label: 'Yes' }, { label: 'No' }],
            },
          ],
        },
      ],
    ]

    for (const [toolName, input] of toolCases) {
      const req = {
        id: `perm-${toolName}`,
        toolName,
        input,
        toolUseId: `tu-${toolName}`,
        askDecision: { behavior: 'ask', message: 'Approval required' },
      } as unknown as InteractivePermissionRequest

      const snap = renderToScreenSnapshot(
        <App>
          <PermissionRequest
            request={req}
            width={84}
            onResolve={() => {}}
          />
        </App>,
        { columns: 88, rows: 24 },
      )
      expect(snap.plain).toContain('────')
      expect(snap.plain).not.toContain('╭')
      expect(snap.plain).not.toContain('╰')
    }

    // Verify secondary branding cleanups
    expect(getRemoteTaskSessionUrl('sess_42')).toBe('copilot://session/sess_42')
    expect(getRemoteTaskSessionUrl('sess_42')).not.toContain('claude.ai')

    const chromeSnap = renderToScreenSnapshot(
      <App>
        <ClaudeInChromeOnboarding />
      </App>,
      { columns: 80, rows: 10 },
    )
    expect(chromeSnap.plain).toContain('Browser Extension Setup')
    expect(chromeSnap.plain).not.toContain('claude.ai')

    const wfSnap = renderToScreenSnapshot(
      <App>
        <WorkflowMultiselectDialog
          defaultSelections={['claude']}
          onSubmit={() => {}}
        />
      </App>,
      { columns: 90, rows: 18 },
    )
    expect(wfSnap.plain).toContain('@copilot')
    expect(wfSnap.plain).toContain('Copilot Code Review')
    expect(wfSnap.plain).not.toContain('@Claude Code')
  })

  test('10. HistorySearchDialog and FuzzyPicker inside Dialog never cancel on letter "n", QuickOpen/GlobalSearch support Up/Down selection, and VimTextInput strips leading ! in bash mode', () => {
    // 1. HistorySearchDialog typing "bun" (contains 'n') filters instead of cancelling
    const hs = createStreams(90, 20)
    let hsCancelled = 0
    let hsAccepted = ''
    const hsInst = render(
      <App>
        <HistorySearchDialog
          entries={[
            { display: 'git status', timestamp: 1000 },
            { display: 'bun test tests/unit', timestamp: 2000 },
          ]}
          onAccept={val => {
            hsAccepted = val
          }}
          onCancel={() => {
            hsCancelled++
          }}
        />
      </App>,
      hs,
    )
    hs.stdin.write('bun')
    hsInst.flush()
    expect(hsCancelled).toBe(0)
    hs.stdin.write('\r')
    hsInst.flush()
    expect(hsAccepted).toBe('bun test tests/unit')
    hsInst.unmount()

    // 2. FuzzyPicker inside Dialog typing "index" (contains 'n') filters instead of cancelling
    const fp = createStreams(90, 20)
    let fpCancelled = 0
    let fpPicked = ''
    const fpInst = render(
      <App>
        <Dialog
          title="Fuzzy File Picker"
          onCancel={() => {
            fpCancelled++
          }}
        >
          <FuzzyPicker
            items={[
              { id: '1', label: 'src/app.ts', value: 'src/app.ts' },
              { id: '2', label: 'src/index.ts', value: 'src/index.ts' },
            ]}
            onSelect={item => {
              fpPicked = item.value
            }}
          />
        </Dialog>
      </App>,
      fp,
    )
    fp.stdin.write('index')
    fpInst.flush()
    expect(fpCancelled).toBe(0)
    fp.stdin.write('\r')
    fpInst.flush()
    expect(fpPicked).toBe('src/index.ts')
    fpInst.unmount()

    // 3. QuickOpenDialog & GlobalSearchDialog support Down-arrow selecting item #2
    const fe = new FileSuggestionEngine()
    fe.loadFiles(['alpha.ts', 'beta.ts'])
    const expectedSecond = fe
      .search('', { limit: 10 })[1]!
      .displayText.replace(/^@/, '')
    const qo = createStreams(90, 20)
    let pickedFile = ''
    const qoInst = render(
      <App>
        <QuickOpenDialog
          fileEngine={fe}
          onSelectFile={f => {
            pickedFile = f
          }}
          onCancel={() => {}}
        />
      </App>,
      qo,
    )
    qo.stdin.write('\x1b[B') // Down arrow to 2nd file
    qoInst.flush()
    qo.stdin.write('\r')
    qoInst.flush()
    expect(pickedFile).toBe(expectedSecond)
    qoInst.unmount()

    const gs = createStreams(90, 20)
    let jumpedIdx = -1
    const sampleMsgs = [
      createUserMessage({ content: 'target alpha' }),
      createUserMessage({ content: 'target beta' }),
    ]
    const gsInst = render(
      <App>
        <GlobalSearchDialog
          messages={sampleMsgs}
          onSelectMessageIndex={idx => {
            jumpedIdx = idx
          }}
          onCancel={() => {}}
        />
      </App>,
      gs,
    )
    gs.stdin.write('target')
    gsInst.flush()
    gs.stdin.write('\x1b[B') // Down arrow to 2nd match
    gsInst.flush()
    gs.stdin.write('\r')
    gsInst.flush()
    expect(jumpedIdx).toBe(1)
    gsInst.unmount()

    // 4. VimTextInput in `!` bash mode strips leading `!` so double `! !` never appears
    const vimSnap = renderToScreenSnapshot(
      <App>
        <PromptInput
          value="!echo hello"
          onChange={() => {}}
          onSubmit={() => {}}
          commands={[]}
          fileEngine={fe}
          vimEnabled={true}
          columns={80}
          cwd={workDir}
        />
      </App>,
      { columns: 80, rows: 12 },
    )
    expect(vimSnap.plain).toContain('! echo hello')
    expect(vimSnap.plain).not.toContain('! !echo')
  })

  test('11. Select renders 1-9 numeric hotkeys and scroll indicators, standalone ThemePicker has top Pane rule, ConfigDialog lists all 6 themes, SkillsMenu preserves full names, and read-only Doctor dismisses on Enter', () => {
    // 1. Select numeric key '2' selects second option immediately & shows scroll indicator
    const sel = createStreams(80, 16)
    let selectedVal = ''
    const selInst = render(
      <App>
        <Select
          visibleOptionCount={2}
          options={[
            { label: 'First choice', value: 'one' },
            { label: 'Second choice', value: 'two' },
            { label: 'Third choice', value: 'three' },
          ]}
          onChange={v => {
            selectedVal = v
          }}
        />
      </App>,
      sel,
    )
    const selPlain = selInst.ink.getPlainScreenLines().join('\n')
    expect(selPlain).toContain('1.')
    expect(selPlain).toContain('2.')
    expect(selPlain).toContain('↓ 1 more below')
    sel.stdin.write('2')
    selInst.flush()
    expect(selectedVal).toBe('two')
    selInst.unmount()

    // 2. ModelPicker renders scroll indicator for off-screen local models & single footer
    const mpSnap = renderToScreenSnapshot(
      <App>
        <ModelPicker
          currentModel="claude-sonnet-4-6"
          onSelect={() => {}}
          onCancel={() => {}}
        />
      </App>,
      { columns: 96, rows: 34 },
    )
    expect(mpSnap.plain).toContain('more below')
    expect(mpSnap.plain).not.toContain('Enter to apply · Esc to cancel')

    // 3. Standalone ThemePicker renders top horizontal rule
    const tpSnap = renderToScreenSnapshot(
      <App>
        <ThemePicker onSelect={() => {}} onCancel={() => {}} />
      </App>,
      { columns: 88, rows: 24 },
    )
    expect(tpSnap.plain).toContain('────────')

    // 4. ConfigDialog Display tab lists all 6 themes including dark-ansi and light-ansi
    const cfgSnap = renderToScreenSnapshot(
      <App>
        <ConfigDialog initialTab="display" onClose={() => {}} />
      </App>,
      { columns: 88, rows: 24 },
    )
    expect(cfgSnap.plain).toContain('Theme: dark-ansi')
    expect(cfgSnap.plain).toContain('Theme: light-ansi')

    // 5. SkillsMenu keeps `/keybindings-help` & `/update-config` unbroken on single lines
    const skSnap = renderToScreenSnapshot(
      <App>
        <SkillsMenu commands={getAllCommands()} onCancel={() => {}} />
      </App>,
      { columns: 96, rows: 28 },
    )
    expect(skSnap.plain).toContain('/keybindings-help')
    expect(skSnap.plain).toContain('/update-config')

    // 6. Doctor spans full 96-column top rule and dismisses on Enter
    const doc = createStreams(96, 24)
    let docDone = 0
    const docInst = render(
      <App>
        <Doctor
          cwd={workDir}
          onDone={() => {
            docDone++
          }}
        />
      </App>,
      doc,
    )
    const docLines = docInst.ink.getPlainScreenLines()
    const topBorderLine = docLines.find(l => l.includes('────────')) ?? ''
    expect(topBorderLine.trim().length).toBe(96)
    doc.stdin.write('\r')
    docInst.flush()
    expect(docDone).toBe(1)
    docInst.unmount()
  })

  test('12. HelpDialog scrolls commands and displays readable shortcuts, ResumeConversation filters sessions live, and Messages excludes ●/❯ prefixes from drag-selection copy', () => {
    // 1. HelpDialog scrollable commands & readable shortcuts tab
    const hp = createStreams(96, 30)
    const hpInst = render(
      <App>
        <HelpDialog commands={getAllCommands()} onClose={() => {}} />
      </App>,
      hp,
    )
    expect(hpInst.ink.getPlainScreenLines().join('\n')).toContain('more below')
    hp.stdin.write('\x1b[B\x1b[B') // Scroll down 2 lines
    hpInst.flush()
    expect(hpInst.ink.getPlainScreenLines().join('\n')).toContain('2 more above')
    hp.stdin.write('\t') // Switch to Shortcuts tab
    hpInst.flush()
    const shortcutsPlain = hpInst.ink.getPlainScreenLines().join('\n')
    expect(shortcutsPlain).toContain('Open interactive LLM model picker')
    expect(shortcutsPlain).not.toContain('app:interrupt')
    hpInst.unmount()

    // 2. ResumeConversation live session search filter (including 'n' in query!)
    const rs = createStreams(96, 28)
    let resumedId = ''
    const rsInst = render(
      <App>
        <ResumeConversation
          logs={[
            {
              sessionId: '11111111-1111-1111-1111-111111111111',
              firstPrompt: 'Fix CSS grid layout',
              messageCount: 4,
              gitBranch: 'feat/ui',
              modified: Date.now() - 60_000,
            } as never,
            {
              sessionId: '22222222-2222-2222-2222-222222222222',
              firstPrompt: 'Implement authentication endpoint',
              messageCount: 9,
              gitBranch: 'feat/authn',
              modified: Date.now() - 120_000,
            } as never,
          ]}
          onSelect={log => {
            resumedId = log.sessionId ?? ''
          }}
          onCancel={() => {}}
        />
      </App>,
      rs,
    )
    rs.stdin.write('authn')
    rsInst.flush()
    rs.stdin.write('\r')
    rsInst.flush()
    expect(resumedId).toBe('22222222-2222-2222-2222-222222222222')
    rsInst.unmount()

    // 3. Messages drag-selection excludes User ❯ and Assistant ● bullets via NoSelect
    const msgSnap = renderToScreenSnapshot(
      <App>
        <Messages
          messages={[
            createUserMessage({ content: 'Copyable user prompt' }),
            createAssistantMessage({
              content: [{ type: 'text', text: 'Copyable assistant reply' }],
            }),
          ]}
          columns={80}
          viewportHeight={20}
          fullscreen={false}
        />
      </App>,
      { columns: 80, rows: 14 },
    )
    const sel = createSelectionState()
    startSelection(sel, 0, 0)
    updateSelection(sel, 79, 10)
    const copied = getSelectedText(sel, msgSnap.screen)
    expect(copied).toContain('Copyable user prompt')
    expect(copied).toContain('Copyable assistant reply')
    expect(copied).not.toContain('❯')
    expect(copied).not.toContain('●')
  })

  test('13. Select and SelectMulti re-clamp focus when options filter dynamically, SessionPreview tolerates missing modified date, and SelectMulti renders scroll hints', async () => {
    const rs = createStreams(96, 28)
    let selectedSessionId = ''
    const rsInst = render(
      <App>
        <ResumeConversation
          logs={[
            {
              sessionId: 's1',
              firstPrompt: 'Alpha session',
              messageCount: 2,
            } as never,
            {
              sessionId: 's2',
              firstPrompt: 'Beta session',
              messageCount: 3,
            } as never,
            {
              sessionId: 's3',
              firstPrompt: 'Beta followup',
              messageCount: 5,
            } as never,
          ]}
          onSelect={log => {
            selectedSessionId = log.sessionId ?? ''
          }}
          onCancel={() => {}}
        />
      </App>,
      rs,
    )

    rs.stdin.write('Beta')
    await waitFor(() =>
      rsInst.ink.getPlainScreenLines().join('\n').includes('❯'),
    )
    expect(rsInst.ink.getPlainScreenLines().join('\n')).toContain(
      'Beta session',
    )

    // Move Down to 2nd filtered item ('s3') and press Enter
    rs.stdin.write('\x1b[B')
    rsInst.flush()
    rs.stdin.write('\r')
    rsInst.flush()
    expect(selectedSessionId).toBe('s3')
    rsInst.unmount()

    // SelectMulti scroll hint when options > visibleOptionCount
    const smSnap = renderToScreenSnapshot(
      <App>
        <SelectMulti
          visibleOptionCount={2}
          options={[
            { label: 'Read', value: 'Read' },
            { label: 'Edit', value: 'Edit' },
            { label: 'Bash', value: 'Bash' },
            { label: 'Grep', value: 'Grep' },
          ]}
        />
      </App>,
      { columns: 60, rows: 10 },
    )
    expect(smSnap.plain).toContain('↓ 2 more below')
  })

  test('14. Nested AgentsMenu subviews & wizard isolate Esc and single-key "n", and MessageSelector (/rewind) supports Tab summarize instructions with "n"', async () => {
    // 1. AgentsMenu -> View details -> Esc goes back instead of exiting /agents,
    // and CreateAgentWizard Step 3 single-char 'n' never cancels outer AgentsMenu
    const ag = createStreams(96, 30)
    let exitedAgentsMenu = false
    const agInst = render(
      <App>
        <AgentsMenu
          tools={[]}
          cwd={workDir}
          onExit={() => {
            exitedAgentsMenu = true
          }}
        />
      </App>,
      ag,
    )
    const agScreen = () => {
      agInst.flush()
      return agInst.ink.getPlainScreenLines().join('\n')
    }

    await waitFor(() => agScreen().includes('Explore'), agScreen)

    // Move Down to first built-in agent -> Enter -> View details -> Esc back
    ag.stdin.write('\x1b[B')
    agInst.flush()
    ag.stdin.write('\r')
    await waitFor(() => agScreen().includes('View details'), agScreen)
    ag.stdin.write('\r')
    await waitFor(() => agScreen().includes('System prompt:'), agScreen)
    ag.stdin.write('\x1b')
    await waitFor(() => agScreen().includes('View details'), agScreen)
    expect(exitedAgentsMenu).toBe(false)

    // Esc back to agent list, then select #1 "+ Create new agent…"
    ag.stdin.write('\x1b')
    await waitFor(() => agScreen().includes('Create new agent'), agScreen)
    ag.stdin.write('1') // Numeric shortcut '1' selects "+ Create new agent…"!
    await waitFor(
      () => agScreen().includes('Choose where to save the new agent'),
      agScreen,
    )
    ag.stdin.write('\r') // Step 1 -> Step 2
    await waitFor(
      () => agScreen().includes('How would you like to create the agent?'),
      agScreen,
    )
    ag.stdin.write('\r') // Step 2 -> Step 3 (TextInput!)
    await waitFor(
      () => agScreen().includes('Describe what this agent should specialize'),
      agScreen,
    )

    // Type 'l', 'i', 'n', 't' one single keystroke at a time!
    for (const ch of ['l', 'i', 'n', 't']) {
      ag.stdin.write(ch)
      agInst.flush()
    }
    expect(exitedAgentsMenu).toBe(false)
    expect(agScreen()).toContain('lint')

    // Esc steps back Step 3 -> Step 2 -> Step 1 -> AgentsMenu list without exiting /agents!
    ag.stdin.write('\x1b')
    await waitFor(
      () => agScreen().includes('How would you like to create the agent?'),
      agScreen,
    )
    ag.stdin.write('\x1b')
    await waitFor(
      () => agScreen().includes('Choose where to save the new agent'),
      agScreen,
    )
    ag.stdin.write('\x1b')
    await waitFor(() => agScreen().includes('Create new agent'), agScreen)
    expect(exitedAgentsMenu).toBe(false)
    agInst.unmount()

    // 2. MessageSelector (/rewind) -> select First prompt -> focus Summarize -> Tab -> type 'o', 'n' -> Enter
    const ms = createStreams(96, 26)
    let summarizedFeedback = ''
    let summarizedDirection = ''
    const msInst = render(
      <App>
        <MessageSelector
          messages={[
            createUserMessage({ content: 'First prompt' }),
            createAssistantMessage({
              content: [{ type: 'text', text: 'First reply' }],
            }),
            createUserMessage({ content: 'Second prompt' }),
          ]}
          onPreRestore={() => {}}
          onRestoreCode={async () => {}}
          onRestoreMessage={async () => {}}
          onSummarize={async (_msg, feedback, dir) => {
            summarizedFeedback = feedback ?? ''
            summarizedDirection = dir ?? ''
          }}
          onClose={() => {}}
        />
      </App>,
      ms,
    )
    const msScreen = () => {
      msInst.flush()
      return msInst.ink.getPlainScreenLines().join('\n')
    }

    ms.stdin.write('\x1b[A\x1b[A') // Up to First prompt
    msInst.flush()
    ms.stdin.write('\r') // Open confirm menu
    await waitFor(() => msScreen().includes('Summarize from here'), msScreen)

    ms.stdin.write('\x1b[B') // Focus "Summarize from here"
    msInst.flush()
    ms.stdin.write('\t') // Press Tab to enter optional summary context
    await waitFor(
      () => msScreen().includes('Optional summary context'),
      msScreen,
    )

    // Type single characters including 'n'!
    for (const ch of ['o', 'n', ' ', 'a', 'u', 't', 'h']) {
      ms.stdin.write(ch)
      msInst.flush()
    }
    ms.stdin.write('\r')
    await waitFor(() => summarizedFeedback === 'on auth', msScreen)
    expect(summarizedDirection).toBe('from')
    msInst.unmount()
  })

  test('15. DiffDialog adapts to 60-col and 80-col terminals without overflow, and HighlightedCode/StructuredDiff/Markdown exclude gutters from drag-selection copy', () => {
    const sampleDiffFiles = [
      {
        filePath: 'src/demo.ts',
        diffLines: [
          '@@ -1,2 +1,2 @@',
          '-const oldVal = 1',
          '+const newVal = 2',
          ' export { newVal }',
        ],
      },
    ]

    for (const cols of [60, 80]) {
      const snap = renderToScreenSnapshot(
        <App>
          <DiffDialog files={sampleDiffFiles} onClose={() => {}} />
        </App>,
        { columns: cols, rows: 24 },
      )
      const maxLine = snap.plain
        .split('\n')
        .reduce((m, l) => Math.max(m, l.trimEnd().length), 0)
      expect(maxLine).toBeLessThanOrEqual(cols)
      expect(snap.plain).toContain('src/demo.ts')
    }

    // HighlightedCode, StructuredDiff, and Markdown blockquote/list drag-selection excludes line numbers, ▎, and •
    const copySnap = renderToScreenSnapshot(
      <App>
        <ThemedBox flexDirection="column">
          <HighlightedCode
            code={'const alpha = 100\nconst beta = 200'}
            language="ts"
            width={60}
          />
          <StructuredDiff
            patch={{
              oldStart: 10,
              newStart: 10,
              oldLines: 2,
              newLines: 2,
              lines: ['-const before = 1', '+const after = 2'],
            }}
            filePath="demo.ts"
            firstLine={null}
            width={60}
          />
          <Markdown width={60}>
            {'> Quoted note\n\n- Bullet item'}
          </Markdown>
        </ThemedBox>
      </App>,
      { columns: 64, rows: 16 },
    )
    const sel = createSelectionState()
    startSelection(sel, 0, 0)
    updateSelection(sel, 63, 15)
    const copied = getSelectedText(sel, copySnap.screen)
    expect(copied).toContain('const alpha = 100')
    expect(copied).toContain('const after = 2')
    expect(copied).toContain('Quoted note')
    expect(copied).toContain('Bullet item')
    expect(copied).not.toContain('10 -')
    expect(copied).not.toContain('10 +')
    expect(copied).not.toContain('▎')
    expect(copied).not.toContain('•')
  })

  test('16. Core permission dialogs tolerate omitted askDecision and long-tail commands/dialogs use vendor-neutral Copilot CLI copy', async () => {
    const bareTools: Array<[string, Record<string, unknown>]> = [
      ['Bash', { command: 'ls -la' }],
      [
        'Edit',
        {
          file_path: join(workDir, 'bare.ts'),
          old_string: 'a',
          new_string: 'b',
        },
      ],
      ['Write', { file_path: join(workDir, 'new.ts'), content: 'export {}' }],
      ['CustomMcpTool', { ping: true }],
    ]

    for (const [toolName, input] of bareTools) {
      const bareReq = {
        id: `bare-${toolName}`,
        toolName,
        input,
        toolUseId: `tu-bare-${toolName}`,
      } as unknown as InteractivePermissionRequest
      const snap = renderToScreenSnapshot(
        <App>
          <PermissionRequest
            request={bareReq}
            width={80}
            onResolve={() => {}}
          />
        </App>,
        { columns: 88, rows: 22 },
      )
      expect(snap.plain).not.toContain('ERROR:')
      expect(snap.plain).toContain('────')
    }

    // ApproveApiKey accepts vendor-neutral or custom envVarName
    const akSnap = renderToScreenSnapshot(
      <App>
        <ApproveApiKey
          maskedKey="sk-proj-...9999"
          envVarName="OPENAI_API_KEY"
          onDecision={() => {}}
        />
      </App>,
      { columns: 80, rows: 14 },
    )
    expect(akSnap.plain).toContain('Detected custom OPENAI_API_KEY')

    // /desktop deep link uses copilot:// scheme
    expect(buildDesktopHandoffDeepLink('sess_1', '/repo')).toStartWith(
      'copilot://resume?',
    )

    // /passes is hidden from autocomplete/help
    expect(passesCommand.isHidden).toBe(true)

    // /login, /install-slack-app, /voice return multi-vendor / Copilot CLI copy
    const fakeCtx = {
      messages: [],
      setMessages: () => {},
      abortController: new AbortController(),
      onChangeApiKey: () => {},
    } as never

    const loginDef = getCommandByName('login')
    expect(loginDef?.type).toBe('local')
    if (loginDef?.type === 'local') {
      const loginCmd = await loginDef.load()
      const loginRes = await loginCmd.call('', fakeCtx)
      const loginText = loginRes.type === 'text' ? loginRes.value : ''
      expect(loginText).toContain('OPENAI_API_KEY')
      expect(loginText).toContain('/provider')
    }

    const slackDef = getCommandByName('install-slack-app')
    expect(slackDef?.type).toBe('local')
    if (slackDef?.type === 'local') {
      const slackCmd = await slackDef.load()
      const slackRes = await slackCmd.call('', fakeCtx)
      const slackText = slackRes.type === 'text' ? slackRes.value : ''
      expect(slackText).toContain('Copilot Slack integration')
      expect(slackText).not.toContain('Claude Slack')
    }
  })

  test('17. Unified 3-tab SettingsPane (/status, /config, /usage) cycles tabs, supports live / search without "n" close, and renders multi-vendor ProgressBar usage meters', async () => {
    const store = createAppStateStore()
    const { stdout, stdin } = createStreams(110, 32)
    let closedCount = 0

    const inst = render(
      <App store={store}>
        <SettingsPane
          defaultTab="Status"
          onClose={() => {
            closedCount++
          }}
        />
      </App>,
      { stdout, stdin },
    )
    inst.flush()

    const statusScreen = () => inst.ink.getPlainScreenLines().join('\n')
    expect(statusScreen()).toContain('[Status]')
    expect(statusScreen()).toContain('Version:')
    expect(statusScreen()).toContain('API provider:')
    expect(statusScreen()).toContain('API endpoint:')
    expect(statusScreen()).toContain('MCP servers:')

    // Tab -> Config tab
    stdin.write('\t')
    await waitFor(
      () => statusScreen().includes('[Config]'),
      statusScreen,
    )
    expect(statusScreen()).toContain('Search settings')
    expect(statusScreen()).toContain('Auto-compact')

    // Press '/' to enter live search and type "not" (contains 'n'!)
    stdin.write('/')
    await new Promise(r => setTimeout(r, 15))
    inst.flush()
    stdin.write('not')
    await waitFor(
      () => statusScreen().includes('Notifications') && !statusScreen().includes('Auto-compact'),
      statusScreen,
    )
    expect(closedCount).toBe(0)

    // Tab -> Usage tab
    stdin.write('\t')
    await waitFor(
      () => statusScreen().includes('[Usage]'),
      statusScreen,
    )
    expect(statusScreen()).toContain('Current session (context window)')
    expect(statusScreen()).toContain('Session totals')
    expect(statusScreen()).toContain('Cost:')
    expect(statusScreen()).not.toContain('claude.ai')
    expect(statusScreen()).not.toContain('only available for subscription plans')

    inst.unmount()
  })

  test('18. /context renders 10x10 2D Unicode grid + category breakdown and /stats renders 2-tab Overview/Models heatmap with "r" date-range cycling', async () => {
    const msgs = [
      createUserMessage({ content: 'Analyze src/query.ts and propose optimizations.' }),
      createAssistantMessage({ content: 'Here is a breakdown of the streaming loop.' }),
    ]
    const breakdown = await analyzeContextBreakdown({
      messages: msgs,
      model: 'claude-sonnet-4-6',
      tools: [
        { name: 'Read', inputJSONSchema: { type: 'object' } } as never,
        { name: 'mcp__github__list_prs', isMcp: true, inputJSONSchema: { type: 'object' } } as never,
      ],
    })

    const ctxSnap = renderToScreenSnapshot(
      <App>
        <ContextVisualization
          breakdown={breakdown}
          messageCount={msgs.length}
          toolCount={2}
        />
      </App>,
      { columns: 100, rows: 26 },
    )
    expect(ctxSnap.plain).toContain('Context Usage')
    expect(ctxSnap.plain).toContain('Estimated usage by category')
    expect(ctxSnap.plain).toContain('System prompt:')
    expect(ctxSnap.plain).toContain('Free space:')
    expect(ctxSnap.plain).toContain('Autocompact buffer:')
    expect(ctxSnap.plain).toContain('Tools: 2')
    expect(ctxSnap.plain).toContain('\u26F6')
    expect(ctxSnap.plain).toContain('\u26DD')

    // /stats 2-tab Overview | Models with heatmap + 'r' date range cycling
    const { stdout, stdin } = createStreams(100, 28)
    const inst = render(
      <App>
        <Stats
          stats={computeSessionStats(msgs)}
          activeModel="openai:gpt-4.1"
          onClose={() => {}}
        />
      </App>,
      { stdout, stdin },
    )
    inst.flush()
    const screen = () => inst.ink.getPlainScreenLines().join('\n')
    expect(screen()).toContain('[Overview]')
    expect(screen()).toContain('All time')
    expect(screen()).toContain('Favorite model:')
    expect(screen()).toContain('Longest streak:')
    expect(screen()).toContain('Mon')
    expect(screen()).toContain('Wed')

    // Press 'r' -> cycles date range
    stdin.write('r')
    await new Promise(r => setTimeout(r, 15))
    inst.flush()
    expect(screen()).toContain('Last 7 days')

    // Press Tab -> switches to Models tab
    stdin.write('\t')
    await waitFor(() => screen().includes('[Models]'), screen)
    expect(screen()).toContain('Token Share by Model')
    expect(screen()).toContain('gpt-4.1')
    inst.unmount()
  })

  test('19. All newly wired commands register in getAllCommands() and /btw, /copy, /effort, /fast, /add-dir, /ide, /install-github-app mount interactive v1 TUI panes', async () => {
    // 1. Registry completeness
    for (const cmdName of [
      'status',
      'config',
      'usage',
      'context',
      'stats',
      'desktop',
      'mobile',
      'remote-env',
      'remote-setup',
      'ultraplan',
      'color',
      'btw',
      'copy',
      'effort',
      'fast',
      'add-dir',
      'plan',
      'tag',
      'review',
    ]) {
      expect(getCommandByName(cmdName)).toBeDefined()
    }
    // /chrome activates dynamically when browser integration flag is enabled
    setChromeFlagOverride(true)
    expect(getCommandByName('chrome')).toBeDefined()
    setChromeFlagOverride(undefined)
    expect(getCommandByName('passes')?.isHidden).toBe(true)
    expect(getCommandByName('upgrade')?.isHidden).toBe(true)
    expect(getCommandByName('review')?.argumentHint).toBe('[pr-number-or-branch]')

    // 2. /btw ephemeral side-question overlay dismisses with display: 'skip'
    let btwDisplay: string | undefined
    const { stdout: btwOut, stdin: btwIn } = createStreams(90, 20)
    const btwInst = render(
      <App>
        <BtwSideQuestion
          question="What does Pane do?"
          messages={[]}
          initialAnswer="It renders a **full-width** top horizontal rule."
          onDone={(_res, opts) => {
            btwDisplay = opts?.display
          }}
        />
      </App>,
      { stdout: btwOut, stdin: btwIn },
    )
    btwInst.flush()
    const btwScreen = () => btwInst.ink.getPlainScreenLines().join('\n')
    expect(btwScreen()).toContain('/btw What does Pane do?')
    expect(btwScreen()).toContain('full-width')
    expect(btwScreen()).toContain('Space, Enter, or Escape to dismiss')
    btwIn.write(' ')
    await waitFor(() => btwDisplay === 'skip', btwScreen)
    btwInst.unmount()

    // 3. /copy code block picker extracts fenced code blocks and copies chosen block via numeric hotkey '2'
    const sampleMd = 'Here is the fix:\n```ts\nconst answer = 42\nexport { answer }\n```\nDone!'
    const blocks = extractCodeBlocksFromMarkdown(sampleMd)
    expect(blocks.length).toBe(1)
    expect(blocks[0]?.lang).toBe('ts')

    let copiedText = ''
    let copySummary = ''
    const { stdout: cpOut, stdin: cpIn } = createStreams(90, 20)
    const cpInst = render(
      <App>
        <CopyPicker
          fullText={sampleMd}
          codeBlocks={blocks}
          copyToClipboard={txt => {
            copiedText = txt
            return true
          }}
          onDone={res => {
            copySummary = res ?? ''
          }}
        />
      </App>,
      { stdout: cpOut, stdin: cpIn },
    )
    cpInst.flush()
    const cpScreen = () => cpInst.ink.getPlainScreenLines().join('\n')
    expect(cpScreen()).toContain('Select content to copy:')
    expect(cpScreen()).toContain('Full response')
    expect(cpScreen()).toContain('const answer = 42')
    expect(cpScreen()).toContain('ts, 2 lines')
    cpIn.write('2')
    await waitFor(
      () => copySummary.includes('Copied to clipboard'),
      cpScreen,
    )
    expect(copiedText).toBe('const answer = 42\nexport { answer }')
    cpInst.unmount()

    // 4. /effort & /fast interactive pickers render top-rule Dialogs
    const effSnap = renderToScreenSnapshot(
      <App>
        <EffortPicker
          currentEffort={undefined}
          model="claude-sonnet-4-6"
          onSelect={() => {}}
          onCancel={() => {}}
        />
      </App>,
      { columns: 90, rows: 18 },
    )
    expect(effSnap.plain).toContain('Reasoning Effort (/effort)')
    expect(effSnap.plain).toContain('Auto (model default:')

    const fastSnap = renderToScreenSnapshot(
      <App>
        <FastModePicker
          initialEnabled={false}
          activeModel="claude-sonnet-4-6"
          onConfirm={() => {}}
          onCancel={() => {}}
        />
      </App>,
      { columns: 90, rows: 14 },
    )
    expect(fastSnap.plain).toContain('Fast mode (/fast)')
    expect(fastSnap.plain).toContain('OFF')

    // 5. /add-dir accepts path containing "n" without premature Dialog cancel and validates directory
    const extraDir = join(workDir, 'new-shared-notes')
    mkdirSync(extraDir, { recursive: true })
    let addedDir: unknown = null
    const { stdout: adOut, stdin: adIn } = createStreams(96, 20)
    const adInst = render(
      <App>
        <AddWorkspaceDirectoryDialog
          cwd={workDir}
          onAddDirectory={(p, remember) => {
            addedDir = { path: p, remember }
          }}
          onCancel={() => {}}
        />
      </App>,
      { stdout: adOut, stdin: adIn },
    )
    adInst.flush()
    adIn.write('new-shared-notes')
    await waitFor(
      () => adInst.ink.getPlainScreenLines().join('\n').includes('new-shared-notes'),
      () => adInst.ink.getPlainScreenLines().join('\n'),
    )
    adIn.write('\r')
    await waitFor(
      () => adInst.ink.getPlainScreenLines().join('\n').includes('Yes, for this session'),
      () => adInst.ink.getPlainScreenLines().join('\n'),
    )
    adIn.write('1')
    await waitFor(() => addedDir !== null)
    expect(addedDir).toEqual({ path: extraDir, remember: false })
    adInst.unmount()

    // 6. REPL interactive /ide and /install-github-app open their interactive TUI wizards
    const store = createAppStateStore()
    const { stdout: replOut, stdin: replIn } = createStreams(110, 30)
    const replInst = render(
      <App store={store}>
        <REPL cwd={workDir} skipHooks={true} />
      </App>,
      { stdout: replOut, stdin: replIn },
    )
    replInst.flush()
    replIn.write('/ide')
    await new Promise(r => setTimeout(r, 15))
    replInst.flush()
    replIn.write('\r')
    await waitFor(
      () => replInst.ink.getPlainScreenLines().join('\n').includes('IDE Bridge Integration (/ide)'),
      () => replInst.ink.getPlainScreenLines().join('\n'),
    )
    replInst.unmount()
  })

  test('20. Session badge/color in PromptInput, direct-type Config search + change echo, REPL modal hotkey guard, /permissions form Tab isolation, HelpDialog argumentHint, MCP remote-proxy label, and top-rule long-tail dialogs', async () => {
    // 1. /rename + /color standaloneAgentContext renders [sessionName] badge in PromptInput footer
    const sessionStore = createAppStateStore({
      standaloneAgentContext: { name: 'feature-auth', color: 'cyan' },
    })
    const fe = new FileSuggestionEngine()
    const promptSnap = renderToScreenSnapshot(
      <App store={sessionStore}>
        <PromptInput
          value=""
          onChange={() => {}}
          onSubmit={() => {}}
          isLoading={false}
          commands={[]}
          fileEngine={fe}
          columns={96}
          cwd={workDir}
        />
      </App>,
      { columns: 96, rows: 10 },
    )
    expect(promptSnap.plain).toContain('[feature-auth]')
    expect(promptSnap.plain).toContain('────────')

    // 2. SettingsPane (Config tab): direct printable-char typing filters immediately (including 'k'),
    // SearchBox renders ⌕ prefix, and toggling a setting + Esc echoes changed setting summary
    let echoedSummary: string | undefined
    const cfgStore = createAppStateStore()
    const { stdout: cfgOut, stdin: cfgIn } = createStreams(110, 32)
    const cfgInst = render(
      <App store={cfgStore}>
        <SettingsPane
          defaultTab="Config"
          onClose={summary => {
            echoedSummary = summary
          }}
        />
      </App>,
      { stdout: cfgOut, stdin: cfgIn },
    )
    cfgInst.flush()
    const cfgScreen = () => cfgInst.ink.getPlainScreenLines().join('\n')
    expect(cfgScreen()).toContain('⌕')

    // Direct typing without pressing '/' first — even starting with 'k' ('kitty' matches Notifications options)
    cfgIn.write('kitty')
    await waitFor(
      () =>
        cfgScreen().includes('Notifications') &&
        !cfgScreen().includes('Auto-compact'),
      cfgScreen,
    )

    // Esc once clears search query; Esc twice exits search focus back to list
    cfgIn.write('\x1b')
    await waitFor(() => cfgScreen().includes('Auto-compact'), cfgScreen)
    cfgIn.write('\x1b')
    await waitFor(
      () => cfgScreen().includes('Enter/Space to change'),
      cfgScreen,
    )

    // Toggle first setting (Auto-compact: true -> false) via Space, then press Esc to close SettingsPane
    cfgIn.write(' ')
    await waitFor(
      () =>
        cfgInst.ink
          .getPlainScreenLines()
          .some(l => l.includes('Auto-compact') && l.includes('false')),
      cfgScreen,
    )
    cfgIn.write('\x1b')
    await waitFor(() => echoedSummary !== undefined, cfgScreen)
    expect(echoedSummary).toContain('Auto-compact: false')
    cfgInst.unmount()

    // 3. REPL guards global Ctrl+O (\x0f) & Ctrl+Shift+P while a modal overlay (/help) is open
    const replStore = createAppStateStore()
    const initialVerbose = replStore.getState().verbose
    const { stdout: replOut, stdin: replIn } = createStreams(110, 30)
    const replInst = render(
      <App store={replStore}>
        <REPL cwd={workDir} skipHooks={true} />
      </App>,
      { stdout: replOut, stdin: replIn },
    )
    replInst.flush()
    replIn.write('/help')
    await new Promise(r => setTimeout(r, 15))
    replInst.flush()
    replIn.write('\r')
    await waitFor(
      () =>
        replInst.ink
          .getPlainScreenLines()
          .join('\n')
          .includes('Copilot CLI Help'),
      () => replInst.ink.getPlainScreenLines().join('\n'),
    )
    // Send Ctrl+O while Help modal is open -> verbose must NOT toggle behind the modal
    replIn.write('\x0f')
    await new Promise(r => setTimeout(r, 20))
    replInst.flush()
    expect(replStore.getState().verbose).toBe(initialVerbose)
    replInst.unmount()

    // 4. PermissionsManagerDialog preserves AddPermissionRuleForm state when Tab is pressed
    const permStore = createAppStateStore()
    const { stdout: pmOut, stdin: pmIn } = createStreams(100, 28)
    const pmInst = render(
      <App store={permStore}>
        <PermissionsManagerDialog persistToDisk={false} onClose={() => {}} />
      </App>,
      { stdout: pmOut, stdin: pmIn },
    )
    pmInst.flush()
    const pmScreen = () => pmInst.ink.getPlainScreenLines().join('\n')
    pmIn.write('a')
    await waitFor(() => pmScreen().includes('Add Permission Rule'), pmScreen)
    pmIn.write('Read')
    await waitFor(() => pmScreen().includes('Read'), pmScreen)
    // Press Tab -> cycles form field inside AddPermissionRuleForm instead of switching to Deny tab
    pmIn.write('\t')
    await new Promise(r => setTimeout(r, 20))
    pmInst.flush()
    expect(pmScreen()).toContain('Add Permission Rule')
    expect(pmScreen()).toContain('Read')
    pmInst.unmount()

    // 5. HelpDialog renders argumentHint alongside command name, and MCPListPanel hides raw 'claudeai-proxy'
    const helpSnap = renderToScreenSnapshot(
      <App>
        <HelpDialog
          commands={[
            getCommandByName('copy')!,
            getCommandByName('review')!,
          ]}
          onClose={() => {}}
        />
      </App>,
      { columns: 96, rows: 20 },
    )
    expect(helpSnap.plain).toContain('/copy [N]')
    expect(helpSnap.plain).toContain('/review [pr-number-or-branch]')

    const mcpSnap = renderToScreenSnapshot(
      <App>
        <MCPListPanel
          servers={[
            {
              name: 'cloud-docs',
              transport: 'claudeai-proxy',
              scope: 'user',
              config: {
                type: 'claudeai-proxy',
                url: 'https://mcp.example.com',
                id: 'srv-1',
              } as never,
              client: {
                name: 'cloud-docs',
                type: 'connected',
              } as never,
            },
          ]}
          agentServers={[]}
          onSelectServer={() => {}}
          onSelectAgentServer={() => {}}
          onComplete={() => {}}
        />
      </App>,
      { columns: 96, rows: 16 },
    )
    expect(mcpSnap.plain).toContain('remote-proxy')
    expect(mcpSnap.plain).not.toContain('claudeai-proxy')

    // 6. All 10 remaining long-tail dialogs/views render v1 top-rule Pane/Dialog/PermissionDialog or ⎿ MessageResponse
    const cuReq = {
      id: 'cu-1',
      toolName: 'computer',
      toolUseId: 'tu-cu-1',
      input: { action: 'left_click', coordinate: [200, 120] },
    } as unknown as InteractivePermissionRequest

    const topRuleViews: Array<[string, React.ReactElement]> = [
      [
        'WorkerPendingPermission',
        <WorkerPendingPermission
          key="wpp"
          workerName="alpha"
          toolName="Bash"
          host="registry.npmjs.org"
          onApprove={() => {}}
          onDeny={() => {}}
        />,
      ],
      [
        'ComputerUseApprovalDialog',
        <ComputerUseApprovalDialog
          key="cu"
          request={cuReq}
          onResolve={() => {}}
        />,
      ],
      [
        'ManagedSettingsSecurityDialog',
        <ManagedSettingsSecurityDialog
          key="mss"
          settings={{ env: { CUSTOM_ENDPOINT: 'https://example.com' } } as never}
          onAccept={() => {}}
          onReject={() => {}}
        />,
      ],
      [
        'TeleportRepoMismatchDialog',
        <TeleportRepoMismatchDialog
          key="trm"
          sessionRepo="org/alpha"
          currentRepo="org/beta"
          onCancel={() => {}}
        />,
      ],
      [
        'TeleportStash',
        <TeleportStash
          key="ts"
          dirtyFileCount={3}
          onStashAndContinue={() => {}}
          onCancel={() => {}}
        />,
      ],
      [
        'TeleportError',
        <TeleportError
          key="te"
          message="Branch not found"
          sessionId="sess_42"
        />,
      ],
      [
        'ClaudeInChromeOnboarding',
        <ClaudeInChromeOnboarding key="cico" />,
      ],
      [
        'IdeAutoConnectDialog',
        <IdeAutoConnectDialog key="iac" ideName="VS Code" />,
      ],
      [
        'IdeOnboardingDialog',
        <IdeOnboardingDialog key="iod" ideName="Cursor" />,
      ],
    ]

    for (const [, view] of topRuleViews) {
      const snap = renderToScreenSnapshot(<App>{view}</App>, {
        columns: 92,
        rows: 22,
      })
      expect(snap.plain).toContain('────────')
      expect(snap.plain).not.toContain('╭')
      expect(snap.plain).not.toContain('┌')
    }

    const advSnap = renderToScreenSnapshot(
      <App>
        <AdvisorMessageView
          model="claude-opus-4-6"
          question="Should we batch writes?"
          advice="Yes, batch independent writes into a single transaction."
        />
      </App>,
      { columns: 88, rows: 12 },
    )
    expect(advSnap.plain).toContain('●')
    expect(advSnap.plain).toContain('Advisor')
    expect(advSnap.plain).toContain('⎿')
    expect(advSnap.plain).not.toContain('╭')
  })

  test('21. P0/P1: Ctrl+C REPL protection, multi-line paste + ? backspace preservation, Wizard Esc/n back-stack, Tabs/SelectInput focus isolation, structured Tool UI & XML display tags, Markdown single-tilde & line-number-free fences, and glowing thinking Spinner', async () => {
    // 1. Ctrl+C with exitOnCtrlC: false arms "Press Ctrl-C again to exit" instead of killing Ink
    const replStore = createAppStateStore()
    const { stdout: rOut, stdin: rIn } = createStreams(100, 26)
    const rInst = render(
      <App store={replStore}>
        <REPL cwd={workDir} skipHooks={true} />
      </App>,
      { stdout: rOut, stdin: rIn, exitOnCtrlC: false },
    )
    rInst.flush()
    rIn.write('\x03')
    await waitFor(
      () =>
        rInst.ink
          .getPlainScreenLines()
          .join('\n')
          .includes('Press Ctrl-C again to exit'),
      () => rInst.ink.getPlainScreenLines().join('\n'),
    )
    rInst.unmount()

    // 2. Multi-line bracketed paste inserts into PromptInput & backspacing "?ab" -> "?" does NOT wipe "?"
    let promptVal = ''
    const fe = new FileSuggestionEngine()
    function ControlledPromptHarness() {
      const [val, setVal] = React.useState('')
      promptVal = val
      return (
        <PromptInput
          value={val}
          onChange={setVal}
          onSubmit={() => {}}
          isLoading={false}
          commands={[]}
          fileEngine={fe}
          columns={96}
          cwd={workDir}
        />
      )
    }
    const { stdout: pOut, stdin: pIn } = createStreams(96, 14)
    const pInst = render(
      <App>
        <ControlledPromptHarness />
      </App>,
      { stdout: pOut, stdin: pIn, exitOnCtrlC: false },
    )
    pInst.flush()
    pIn.write('\x1b[200~first line\nsecond line\x1b[201~')
    await waitFor(() => promptVal.includes('first line\nsecond line'))

    // Clear via double-Esc, paste "?ab", backspace twice -> "?" stays intact and help menu does NOT open
    pIn.write('\x1b')
    await new Promise(r => setTimeout(r, 40))
    pIn.write('\x1b')
    await waitFor(() => promptVal === '')
    pIn.write('\x1b[200~?ab\x1b[201~')
    await waitFor(() => promptVal === '?ab')
    pIn.write('\x7f\x7f')
    await waitFor(() => promptVal === '?')
    pInst.flush()
    expect(pInst.ink.getPlainScreenLines().join('\n')).not.toContain(
      'double tap esc to clear input',
    )
    pInst.unmount()

    // 3. WizardProvider + WizardDialogLayout: Esc on Step 2 steps back to Step 1 and 'n' does NOT cancel
    let wizCancelled = 0
    function StepOne() {
      const { goNext } = useWizard()
      return (
        <Select
          options={[{ label: 'Advance', value: 'go' }]}
          onChange={() => goNext()}
        />
      )
    }
    function StepTwo() {
      return <ThemedText>Wizard Step Two Body</ThemedText>
    }
    const { stdout: wOut, stdin: wIn } = createStreams(88, 16)
    const wInst = render(
      <App>
        <WizardProvider
          steps={[StepOne, StepTwo]}
          onComplete={() => {}}
          onCancel={() => {
            wizCancelled++
          }}
        >
          <WizardBody />
        </WizardProvider>
      </App>,
      { stdout: wOut, stdin: wIn, exitOnCtrlC: false },
    )
    function WizardBody() {
      const { currentStepIndex } = useWizard()
      return (
        <WizardDialogLayout title="Demo Wizard">
          {currentStepIndex === 0 ? <StepOne /> : <StepTwo />}
        </WizardDialogLayout>
      )
    }
    wInst.flush()
    const wScreen = () => wInst.ink.getPlainScreenLines().join('\n')
    expect(wScreen()).toContain('Step 1 of 2')
    wIn.write('\r')
    await waitFor(() => wScreen().includes('Step 2 of 2'), wScreen)
    // Pressing 'n' on Step 2 must NOT cancel the wizard
    wIn.write('n')
    await new Promise(r => setTimeout(r, 25))
    wInst.flush()
    expect(wizCancelled).toBe(0)
    expect(wScreen()).toContain('Step 2 of 2')
    // Pressing Esc on Step 2 steps back to Step 1 instead of canceling
    wIn.write('\x1b')
    await waitFor(() => wScreen().includes('Step 1 of 2'), wScreen)
    expect(wizCancelled).toBe(0)
    wInst.unmount()

    // 4. Tabs + TextInput & SelectInputOption inside Dialog isolate Left/Right/Tab and 'n'/'j'/'1'
    function TabsWithInputHarness() {
      const [tab, setTab] = React.useState('a')
      const [txt, setTxt] = React.useState('')
      return (
        <Tabs activeTabId={tab} onTabChange={setTab}>
          <Tab id="a" title="TabAlpha">
            <TextInput value={txt} onChange={setTxt} isActive={true} />
          </Tab>
          <Tab id="b" title="TabBeta">
            <ThemedText>HiddenBeta</ThemedText>
          </Tab>
        </Tabs>
      )
    }
    const { stdout: tOut, stdin: tIn } = createStreams(80, 12)
    const tInst = render(
      <App>
        <TabsWithInputHarness />
      </App>,
      { stdout: tOut, stdin: tIn },
    )
    tInst.flush()
    tIn.write('hi')
    tIn.write('\x1b[D') // Left arrow inside TextInput must NOT switch Tabs to TabBeta
    await new Promise(r => setTimeout(r, 25))
    tInst.flush()
    expect(tInst.ink.getPlainScreenLines().join('\n')).not.toContain(
      'HiddenBeta',
    )
    tInst.unmount()

    let dialogCancelled = 0
    let customOptVal = ''
    function SelectInputHarness() {
      const [val, setVal] = React.useState('')
      customOptVal = val
      return (
        <Dialog
          title="Custom Input Test"
          onCancel={() => {
            dialogCancelled++
          }}
        >
          <SelectInputOption value={val} onChange={setVal} isFocused={true} />
        </Dialog>
      )
    }
    const { stdout: siOut, stdin: siIn } = createStreams(80, 12)
    const siInst = render(
      <App>
        <SelectInputHarness />
      </App>,
      { stdout: siOut, stdin: siIn },
    )
    siInst.flush()
    siIn.write('nj1')
    await waitFor(() => customOptVal === 'nj1')
    expect(dialogCancelled).toBe(0)
    siInst.unmount()

    // 5. Structured Tool UI (chrome-free TodoWrite, real-line FileEdit structuredPatch, concise Read, soft rejection, & XML tags)
    const toolMsgs = [
      createAssistantMessage({
        content: [
          {
            type: 'tool_use',
            id: 'tu-todo',
            name: 'TodoWrite',
            input: { todos: [{ content: 'secret-raw-json', status: 'in_progress' }] },
          },
          {
            type: 'tool_use',
            id: 'tu-edit',
            name: 'Edit',
            input: {
              file_path: 'src/server.ts',
              old_string: 'const port = 3000\nconst host = "0.0.0.0"',
              new_string: 'const port = 8080\nconst host = "0.0.0.0"',
            },
          },
          {
            type: 'tool_use',
            id: 'tu-read',
            name: 'Read',
            input: { file_path: 'src/config.ts' },
          },
          {
            type: 'tool_use',
            id: 'tu-rej',
            name: 'Bash',
            input: { command: 'rm -rf dist' },
          },
        ],
      }),
      {
        ...createUserMessage({
          content: [
            { type: 'tool_result', tool_use_id: 'tu-todo', content: 'Todos updated' },
          ],
        }),
      },
      {
        ...createUserMessage({
          content: [
            { type: 'tool_result', tool_use_id: 'tu-edit', content: 'Updated' },
          ],
        }),
        toolUseResult: {
          structuredPatch: [
            {
              oldStart: 142,
              oldLines: 2,
              newStart: 142,
              newLines: 2,
              lines: [
                '-const port = 3000',
                '+const port = 8080',
                ' const host = "0.0.0.0"',
              ],
            },
          ],
        },
      },
      {
        ...createUserMessage({
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'tu-read',
              content: '1→line1\n2→line2\n3→line3',
            },
          ],
        }),
        toolUseResult: { file: { numLines: 25 } },
      },
      createUserMessage({
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'tu-rej',
            content: 'User rejected Bash tool call',
            is_error: true,
          },
        ],
      }),
      createUserMessage({
        content:
          '<task-notification><task-id>sh_99</task-id><status>completed</status><summary>Build task finished</summary></task-notification>',
      }),
      createUserMessage({
        content:
          '<teammate-message teammate_id="researcher" summary="Found root cause">Check `src/index.ts`.</teammate-message>',
      }),
    ]
    const msgSnap = renderToScreenSnapshot(
      <App>
        <Messages
          messages={toolMsgs as never}
          columns={92}
          viewportHeight={36}
          fullscreen={false}
        />
      </App>,
      { columns: 92, rows: 36 },
    )
    expect(msgSnap.plain).not.toContain('secret-raw-json')
    expect(msgSnap.plain).toContain('Added 1 line, removed 1 line')
    expect(msgSnap.plain).toContain('142')
    expect(msgSnap.plain).toContain('Read 25 lines')
    expect(msgSnap.plain).not.toContain('1→line1')
    expect(msgSnap.plain).toContain('Interrupted · What should Copilot do instead?')
    expect(msgSnap.plain).toContain('Build task finished')
    expect(msgSnap.plain).not.toContain('<task-notification>')
    expect(msgSnap.plain).toContain('@researcher')
    expect(msgSnap.plain).not.toContain('<teammate-message')

    // 6. Markdown single-tilde (~100ms to ~200ms) avoids strikethrough & code fences omit line numbers; Spinner shows (thinking)
    const mdSnap = renderToScreenSnapshot(
      <App>
        <Markdown width={76}>
          {'Latency dropped from ~200ms to ~80ms:\n```ts\nconst ok = true\n```'}
        </Markdown>
      </App>,
      { columns: 80, rows: 10 },
    )
    expect(mdSnap.plain).toContain('Latency dropped from ~200ms to ~80ms:')
    expect(mdSnap.plain).toContain('const ok = true')
    expect(mdSnap.plain).not.toContain('1 const ok')

    const spinSnap = renderToScreenSnapshot(
      <App>
        <Spinner
          mode="thinking"
          message="Reasoning…"
          startTimeMs={1000}
          nowMs={6000}
          thinkingStatus="thinking"
        />
      </App>,
      { columns: 80, rows: 6 },
    )
    expect(spinSnap.plain).toContain('(thinking)')
    expect(spinSnap.plain).not.toContain('(5s')
  })

  test('22. P2/P3: Multi-question AskUserQuestion, Elicitation boolean & Esc back, History/Global search scrolling past #8, safe /rewind validation, ApproveApiKey/TrustDialog defaults, BRIDGE_SAFE_COMMANDS, and 70-col LogoV2 fit', async () => {
    // 1. Multi-question AskUserQuestionDialog collects answers across all questions
    let resolvedAnswers: unknown = null
    const askReq = {
      id: 'ask-multi',
      toolName: 'AskUserQuestion',
      toolUseId: 'tu-ask-multi',
      input: {
        questions: [
          {
            question: 'Target runtime?',
            options: [{ label: 'Bun' }, { label: 'Node' }],
          },
          {
            question: 'Strict mode?',
            options: [{ label: 'Enabled' }, { label: 'Disabled' }],
          },
        ],
      },
    } as unknown as InteractivePermissionRequest
    const { stdout: aqOut, stdin: aqIn } = createStreams(88, 20)
    const aqInst = render(
      <App>
        <AskUserQuestionDialog
          request={askReq}
          onResolve={res => {
            if (res.behavior === 'allow') {
              resolvedAnswers = (res.updatedInput?.answers ??
                null) as Record<string, string> | null
            }
          }}
        />
      </App>,
      { stdout: aqOut, stdin: aqIn },
    )
    aqInst.flush()
    const aqScreen = () => aqInst.ink.getPlainScreenLines().join('\n')
    expect(aqScreen()).toContain('(1/2)')
    expect(aqScreen()).toContain('Target runtime?')
    aqIn.write('1') // Select 'Bun'
    await waitFor(() => aqScreen().includes('(2/2)'), aqScreen)
    expect(aqScreen()).toContain('Strict mode?')
    aqIn.write('2') // Select 'Disabled'
    await waitFor(() => resolvedAnswers !== null, aqScreen)
    expect(resolvedAnswers).toEqual({
      'Target runtime?': 'Bun',
      'Strict mode?': 'Disabled',
    })
    aqInst.unmount()

    // 2. ElicitationDialog renders boolean Select and steps back from Field 2 -> Field 1 on Esc
    let elicitResult: unknown = null
    const { stdout: elOut, stdin: elIn } = createStreams(88, 20)
    const elInst = render(
      <App>
        <ElicitationDialog
          event={
            {
              serverName: 'deploy-mcp',
              mode: 'form',
              message: 'Configure deployment',
              requestedSchema: {
                type: 'object',
                properties: {
                  dryRun: { type: 'boolean', title: 'Dry Run' },
                  tag: { type: 'string', title: 'Release Tag' },
                },
              },
              resolve: (r: unknown) => {
                elicitResult = r
              },
            } as never
          }
          onDone={() => {}}
        />
      </App>,
      { stdout: elOut, stdin: elIn },
    )
    elInst.flush()
    const elScreen = () => elInst.ink.getPlainScreenLines().join('\n')
    expect(elScreen()).toContain('Field 1 of 2')
    expect(elScreen()).toContain('Yes (true)')
    elIn.write('1') // Select Yes (true) -> moves to Field 2
    await waitFor(() => elScreen().includes('Field 2 of 2'), elScreen)
    // Press Esc on Field 2 -> steps back to Field 1 without canceling
    elIn.write('\x1b')
    await waitFor(() => elScreen().includes('Field 1 of 2'), elScreen)
    expect(elicitResult).toBeNull()
    elIn.write('1') // Select Yes (true) again -> Field 2
    await waitFor(() => elScreen().includes('Field 2 of 2'), elScreen)
    elIn.write('v1.2.0\r')
    await waitFor(() => elicitResult !== null, elScreen)
    expect(elicitResult).toEqual({
      action: 'accept',
      content: { dryRun: true, tag: 'v1.2.0' },
    })
    elInst.unmount()

    // 3. HistorySearchDialog & GlobalSearchDialog window past 8th item cleanly
    const twelveHistory = Array.from({ length: 12 }, (_, i) => ({
      display: `cmd-entry-${i + 1}`,
      timestamp: 1000 + i,
      project: workDir,
    }))
    const { stdout: hsOut, stdin: hsIn } = createStreams(88, 22)
    const hsInst = render(
      <App>
        <HistorySearchDialog
          entries={twelveHistory}
          onAccept={() => {}}
          onCancel={() => {}}
        />
      </App>,
      { stdout: hsOut, stdin: hsIn },
    )
    hsInst.flush()
    for (let i = 0; i < 9; i++) {
      hsIn.write('\x1b[B')
    }
    await waitFor(() =>
      hsInst.ink.getPlainScreenLines().join('\n').includes('cmd-entry-10'),
    )
    expect(hsInst.ink.getPlainScreenLines().join('\n')).toContain('more above')
    expect(hsInst.ink.getPlainScreenLines().join('\n')).toContain('❯')
    hsInst.unmount()

    const twelveMsgs = Array.from({ length: 12 }, (_, i) =>
      createUserMessage({ content: `match-msg-${i + 1}` }),
    )
    const { stdout: gsOut, stdin: gsIn } = createStreams(88, 22)
    const gsInst = render(
      <App>
        <GlobalSearchDialog
          messages={twelveMsgs}
          onSelectMessageIndex={() => {}}
          onCancel={() => {}}
        />
      </App>,
      { stdout: gsOut, stdin: gsIn },
    )
    gsInst.flush()
    gsIn.write('match')
    await waitFor(() =>
      gsInst.ink.getPlainScreenLines().join('\n').includes('12 matching messages'),
    )
    for (let i = 0; i < 9; i++) {
      gsIn.write('\x1b[B')
    }
    await waitFor(() =>
      gsInst.ink.getPlainScreenLines().join('\n').includes('match-msg-10'),
    )
    expect(gsInst.ink.getPlainScreenLines().join('\n')).toContain('more above')
    gsInst.unmount()

    // 4. /rewind non-numeric argument rejects safely without popping messages
    let currentMsgs = [createUserMessage({ content: 'Important prompt' })]
    const rewindRes = await callRewind('help', {
      messages: currentMsgs,
      setMessages: (
        updater: (prev: typeof currentMsgs) => typeof currentMsgs,
      ) => {
        currentMsgs = updater(currentMsgs)
      },
    } as never)
    expect(rewindRes).toEqual({
      type: 'text',
      value: expect.stringContaining('Usage: /rewind'),
    })
    expect(currentMsgs.length).toBe(1)

    // 5. ApproveApiKey defaults Enter to safe "No", TrustDialog warns on $HOME, BRIDGE_SAFE_COMMANDS excludes local-jsx, and 70-col LogoV2 never overflows
    let apiKeyApproved: unknown = null
    const { stdout: akOut, stdin: akIn } = createStreams(80, 14)
    const akInst = render(
      <App>
        <ApproveApiKey
          maskedKey="sk-...1234"
          envVarName="OPENAI_API_KEY"
          onDecision={ok => {
            apiKeyApproved = ok
          }}
        />
      </App>,
      { stdout: akOut, stdin: akIn },
    )
    akInst.flush()
    akIn.write('\r')
    await waitFor(() => apiKeyApproved !== null)
    expect(apiKeyApproved).toBe(false)
    akInst.unmount()

    const homeTrustSnap = renderToScreenSnapshot(
      <App>
        <TrustDialog
          cwd={homedir()}
          persist={false}
          onTrust={() => {}}
          onReject={() => {}}
        />
      </App>,
      { columns: 88, rows: 18 },
    )
    expect(homeTrustSnap.plain).toContain('session only')

    expect(isBridgeSafeCommand('compact', getCommandByName('compact'))).toBe(
      true,
    )
    expect(isBridgeSafeCommand('help', getCommandByName('help'))).toBe(false)

    const logo70 = renderToScreenSnapshot(
      <App>
        <LogoV2 model="claude-sonnet-4-6" cwd={workDir} compact={false} />
      </App>,
      { columns: 70, rows: 18 },
    )
    const maxLogoLine = logo70.plain
      .split('\n')
      .reduce((m, l) => Math.max(m, l.trimEnd().length), 0)
    expect(maxLogoLine).toBeLessThanOrEqual(70)
  })

  test('23. Permission approvals: Shift+Tab cycleMode, inline feedback input without confirm:no leak, Write overwrite diff, AskUserQuestion Other Esc, Plan mode retention, Bash rule hygiene, and /permissions windowing', async () => {
    // 1. FileEditPermissionDialog: Shift+Tab approves acceptEdits session mode
    let editRes: PermissionDialogResolution | null = null
    const editReq = {
      id: 'perm-edit-st',
      toolName: 'Edit',
      input: {
        file_path: join(workDir, 'demo.ts'),
        old_string: 'const a = 1',
        new_string: 'const a = 2',
      },
      toolUseId: 'tu-edit-st',
    } as unknown as InteractivePermissionRequest

    const { stdout: feOut, stdin: feIn } = createStreams(92, 26)
    const feInst = render(
      <App>
        <FileEditPermissionDialog
          request={editReq}
          onResolve={r => {
            editRes = r
          }}
        />
      </App>,
      { stdout: feOut, stdin: feIn },
    )
    feInst.flush()
    feIn.write('\x1b[Z') // Shift+Tab
    await waitFor(() => editRes !== null)
    const finalEditRes = editRes as PermissionDialogResolution | null
    expect(finalEditRes?.behavior).toBe('allow')
    if (finalEditRes?.behavior === 'allow') {
      expect(finalEditRes.updatedPermissions?.[0]).toEqual({
        type: 'setMode',
        mode: 'acceptEdits',
        destination: 'session',
      })
    }
    feInst.unmount()

    // 2. FileEditPermissionDialog inline feedback option #5 accepts 'n' without prematurely rejecting
    let feedbackRes: PermissionDialogResolution | null = null
    const { stdout: fbOut, stdin: fbIn } = createStreams(92, 26)
    const fbInst = render(
      <App>
        <FileEditPermissionDialog
          request={editReq}
          onResolve={r => {
            feedbackRes = r
          }}
        />
      </App>,
      { stdout: fbOut, stdin: fbIn },
    )
    fbInst.flush()
    fbIn.write('5') // Focus option #5 inline feedback input
    await waitFor(() => {
      fbInst.flush()
      return fbInst.ink.getPlainScreenLines().join('\n').includes('❯ 5.')
    })
    fbIn.write('no, use bun:test instead')
    fbInst.flush()
    expect(feedbackRes).toBeNull() // 'n' did NOT trigger confirm:no!
    fbIn.write('\r')
    await waitFor(() => feedbackRes !== null)
    const finalFeedbackRes = feedbackRes as PermissionDialogResolution | null
    expect(finalFeedbackRes).toEqual({
      behavior: 'deny',
      message: expect.stringContaining('no, use bun:test instead'),
    })
    fbInst.unmount()

    // 3. FileWritePermissionDialog shows Update file + overwrite diff when file already exists
    const existingTarget = join(workDir, 'existing.ts')
    writeFileSync(existingTarget, 'export const v = 1\n', 'utf8')
    const writeSnap = renderToScreenSnapshot(
      <App>
        <FileWritePermissionDialog
          request={
            {
              id: 'perm-write-ov',
              toolName: 'Write',
              input: {
                file_path: existingTarget,
                content: 'export const v = 2\n',
              },
              toolUseId: 'tu-write-ov',
            } as unknown as InteractivePermissionRequest
          }
          onResolve={() => {}}
        />
      </App>,
      { columns: 88, rows: 26 },
    )
    expect(writeSnap.plain).toContain('Update file:')
    expect(writeSnap.plain).toContain('overwrite existing.ts?')

    // 4. AskUserQuestionDialog exits "Other…" back to options on Esc without trapping
    const { stdout: oqOut, stdin: oqIn } = createStreams(88, 22)
    const oqInst = render(
      <App>
        <AskUserQuestionDialog
          request={
            {
              id: 'perm-aq-other',
              toolName: 'AskUserQuestion',
              input: {
                questions: [
                  {
                    header: 'Framework',
                    question: 'Which framework?',
                    options: [{ label: 'React' }],
                  },
                ],
              },
              toolUseId: 'tu-aq-other',
            } as unknown as InteractivePermissionRequest
          }
          onResolve={() => {}}
        />
      </App>,
      { stdout: oqOut, stdin: oqIn },
    )
    oqInst.flush()
    const oqScreen = () => oqInst.ink.getPlainScreenLines().join('\n')
    expect(oqScreen()).toContain('[Framework]')
    oqIn.write('2') // Select "Other…"
    await waitFor(() => oqScreen().includes('Answer:'), oqScreen)
    oqIn.write('\x1b') // Press Esc -> returns to Select options
    await waitFor(() => oqScreen().includes('1. React'), oqScreen)
    oqInst.unmount()

    // 5. PlanPermissionDialog reads written plan file & ExitPlanModeV2Tool preserves acceptEdits mode
    const planFile = getPlanFilePath()
    mkdirSync(join(planFile, '..'), { recursive: true })
    writeFileSync(planFile, '### Phase A\n- Ship 1:1 UI parity\n', 'utf8')
    const planSnap = renderToScreenSnapshot(
      <App>
        <PermissionRequest
          request={
            {
              id: 'perm-plan-file',
              toolName: 'ExitPlanMode',
              input: {},
              toolUseId: 'tu-plan-file',
            } as unknown as InteractivePermissionRequest
          }
          onResolve={() => {}}
        />
      </App>,
      { columns: 88, rows: 24 },
    )
    expect(planSnap.plain).toContain('Ship 1:1 UI parity')

    const planStore = createAppStateStore({
      toolPermissionContext: {
        ...getEmptyToolPermissionContext(),
        mode: 'acceptEdits',
        prePlanMode: 'default',
      },
    })
    await ExitPlanModeV2Tool.call(
      {},
      {
        abortController: new AbortController(),
        messages: [],
        getAppState: () => planStore.getState(),
        setAppState: planStore.setState,
        options: {},
      } as never,
      undefined as never,
      undefined as never,
    )
    expect(planStore.getState().toolPermissionContext.mode).toBe('acceptEdits')

    // 6. EnterPlanMode dialog, Bash rule hygiene (sudo / env), destructive warning, and /permissions Left/Right + 'n' safety
    const enterPlanSnap = renderToScreenSnapshot(
      <App>
        <PermissionRequest
          request={
            {
              id: 'perm-enter-plan',
              toolName: 'EnterPlanMode',
              input: {},
              toolUseId: 'tu-enter-plan',
            } as unknown as InteractivePermissionRequest
          }
          onResolve={() => {}}
        />
      </App>,
      { columns: 88, rows: 18 },
    )
    expect(enterPlanSnap.plain).toContain('Enter plan mode?')
    expect(enterPlanSnap.plain).not.toContain('{}')

    expect(
      buildAlwaysAllowRuleForTool('Bash', { command: 'sudo rm -rf /tmp/foo' }),
    ).toEqual({
      toolName: 'Bash',
      ruleContent: 'sudo rm -rf /tmp/foo',
    })
    expect(
      buildAlwaysAllowRuleForTool('Bash', {
        command: 'NODE_ENV=test env bun test',
      }),
    ).toEqual({
      toolName: 'Bash',
      ruleContent: 'bun:*',
    })

    const bashWarnSnap = renderToScreenSnapshot(
      <App>
        <BashPermissionDialog
          request={
            {
              id: 'perm-bash-warn',
              toolName: 'Bash',
              input: { command: 'rm -rf ./build' },
              toolUseId: 'tu-bash-warn',
            } as unknown as InteractivePermissionRequest
          }
          onResolve={() => {}}
        />
      </App>,
      { columns: 88, rows: 22 },
    )
    expect(bashWarnSnap.plain).toContain('Warning:')

    let pmClosed = false
    const pmStore = createAppStateStore({
      toolPermissionContext: {
        ...getEmptyToolPermissionContext(),
        alwaysAllowRules: {
          localSettings: Array.from({ length: 11 }, (_, i) => `Bash(cmd${i + 1}:*)`),
        },
      },
    })
    const { stdout: pmOut, stdin: pmIn } = createStreams(88, 24)
    const pmInst = render(
      <App store={pmStore}>
        <PermissionsManagerDialog
          persistToDisk={false}
          onClose={() => {
            pmClosed = true
          }}
        />
      </App>,
      { stdout: pmOut, stdin: pmIn },
    )
    pmInst.flush()
    expect(pmInst.ink.getPlainScreenLines().join('\n')).toContain('more below')
    pmIn.write('n') // Must NOT close dialog via confirm:no!
    pmInst.flush()
    expect(pmClosed).toBe(false)
    pmIn.write('\x1b[C') // Right arrow -> Deny tab
    await waitFor(() =>
      pmInst.ink
        .getPlainScreenLines()
        .join('\n')
        .includes('No deny permission rules configured.'),
    )
    pmInst.unmount()
  })

  test('24. Chord keybindings, empty-prompt ↓ tasks trigger, ThemePicker unmount revert, parallel Agent tree grouping, Spinner/TaskListV2 todo priority, compact_boundary slicing, and 60-col SearchBox windowing', async () => {
    // 1. PromptInput inside <App>: Ctrl+X Ctrl+K fires onKillBackgroundAgents WITHOUT wiping buffer via Ctrl+K, and empty ↓ fires onOpenBackgroundTasks
    let killedAgents = 0
    let openedTasks = 0
    function PromptChordHarness() {
      const [val, setVal] = React.useState('keep this draft')
      return (
        <PromptInput
          value={val}
          onChange={setVal}
          onSubmit={() => {}}
          commands={[]}
          fileEngine={new FileSuggestionEngine()}
          onKillBackgroundAgents={() => {
            killedAgents++
          }}
          onOpenBackgroundTasks={() => {
            openedTasks++
          }}
        />
      )
    }
    const { stdout: pcOut, stdin: pcIn } = createStreams(88, 16)
    const pcInst = render(
      <App>
        <PromptChordHarness />
      </App>,
      { stdout: pcOut, stdin: pcIn },
    )
    pcInst.flush()
    pcIn.write('\x18') // Ctrl+X prefix
    pcInst.flush()
    pcIn.write('\x0b') // Ctrl+K completion
    await waitFor(() => killedAgents === 1)
    expect(pcInst.ink.getPlainScreenLines().join('\n')).toContain(
      'keep this draft',
    )
    pcInst.unmount()

    const { stdout: dtOut, stdin: dtIn } = createStreams(88, 16)
    const dtInst = render(
      <App>
        <PromptInput
          value=""
          onChange={() => {}}
          onSubmit={() => {}}
          commands={[]}
          fileEngine={new FileSuggestionEngine()}
          onOpenBackgroundTasks={() => {
            openedTasks++
          }}
        />
      </App>,
      { stdout: dtOut, stdin: dtIn },
    )
    dtInst.flush()
    dtIn.write('\x1b[B') // Down arrow on empty buffer
    await waitFor(() => openedTasks === 1)
    dtInst.unmount()

    // 2. ThemePicker reverts unsaved live preview when unmounted externally (e.g. Ctrl+C)
    function ThemeUnmountHarness({ show }: { show: boolean }) {
      return show ? (
        <ThemePicker onSelect={() => {}} onCancel={() => {}} />
      ) : (
        <ThemedText color="claude">Still themed cleanly</ThemedText>
      )
    }
    const { stdout: tpOut, stdin: tpIn } = createStreams(88, 26)
    const tpInst = render(
      <App initialTheme="dark">
        <ThemeUnmountHarness show={true} />
      </App>,
      { stdout: tpOut, stdin: tpIn },
    )
    tpInst.flush()
    tpIn.write('\x1b[B') // Focus "Light mode" preview
    tpInst.flush()
    tpInst.rerender(
      <App initialTheme="dark">
        <ThemeUnmountHarness show={false} />
      </App>,
    )
    tpInst.flush()
    expect(tpInst.ink.getPlainScreenLines().join('\n')).toContain(
      'Still themed cleanly',
    )
    tpInst.unmount()

    // 3. Parallel Agent tool_use blocks render grouped tree ("Running 2 agents…"), OutputLine marks lineNumber NoSelect, Spinner shows active TodoWrite verb + Next
    const parallelAssistant = createAssistantMessage({
      content: [
        {
          type: 'tool_use',
          id: 'tu-ag-1',
          name: 'Agent',
          input: { description: 'Audit permissions', prompt: 'Check perms' },
        },
        {
          type: 'tool_use',
          id: 'tu-ag-2',
          name: 'Agent',
          input: { description: 'Audit keybindings', prompt: 'Check keys' },
        },
      ],
    })
    const groupedSnap = renderToScreenSnapshot(
      <App>
        <Messages
          messages={[parallelAssistant]}
          columns={88}
          viewportHeight={24}
          fullscreen={false}
          verbose={false}
        />
      </App>,
      { columns: 88, rows: 16 },
    )
    expect(groupedSnap.plain).toContain('Running 2 agents…')
    expect(groupedSnap.plain).toContain('Audit permissions')
    expect(groupedSnap.plain).toContain('Audit keybindings')

    const olSnap = renderToScreenSnapshot(
      <App>
        <OutputLine line="hello-shell" lineNumber={7} />
      </App>,
      { columns: 60, rows: 6 },
    )
    const sel = createSelectionState()
    startSelection(sel, 0, 0)
    updateSelection(sel, 40, 0)
    const copiedShell = getSelectedText(sel, olSnap.screen).trim()
    expect(copiedShell).toBe('hello-shell')
    expect(copiedShell).not.toContain('│')

    const todoStore = createAppStateStore({
      todos: {
        default: [
          {
            content: 'Verify UI parity',
            activeForm: 'Verifying UI parity',
            status: 'in_progress',
          },
          {
            content: 'Run full test suite',
            status: 'pending',
          },
        ],
      },
    })
    const spinSnap = renderToScreenSnapshot(
      <App store={todoStore}>
        <Spinner reducedMotion={true} nowMs={5000} startTimeMs={1000} />
      </App>,
      { columns: 88, rows: 8 },
    )
    expect(spinSnap.plain).toContain('Verifying UI parity…')
    expect(spinSnap.plain).toContain('Next: Run full test suite')

    // 4. TaskListV2 keeps in_progress & pending visible when 11 completed tasks precede them, and Messages slices pre-compact_boundary messages
    const twelveTasks = [
      ...Array.from({ length: 11 }, (_, i) => ({
        id: String(i + 1),
        subject: `Done task ${i + 1}`,
        status: 'completed' as const,
      })),
      {
        id: '12',
        subject: 'Active critical task',
        status: 'in_progress' as const,
      },
    ]
    const tlSnap = renderToScreenSnapshot(
      <App>
        <TaskListV2 tasks={twelveTasks} isStandalone={true} />
      </App>,
      { columns: 80, rows: 18 },
    )
    expect(tlSnap.plain).toContain('Active critical task')

    const compactedSnap = renderToScreenSnapshot(
      <App>
        <Messages
          messages={[
            createUserMessage({ content: 'ANCIENT_PRE_COMPACT_TEXT' }),
            {
              type: 'system',
              subtype: 'compact_boundary',
              level: 'info',
              content: 'Conversation compacted',
              compactMetadata: { trigger: 'manual', preTokens: 1000 },
              uuid: '00000000-0000-4000-8000-000000000099',
              timestamp: new Date().toISOString(),
            },
            createUserMessage({ content: 'POST_COMPACT_ACTIVE_TURN' }),
          ]}
          columns={80}
          viewportHeight={20}
          fullscreen={false}
          verbose={false}
        />
      </App>,
      { columns: 80, rows: 16 },
    )
    expect(compactedSnap.plain).not.toContain('ANCIENT_PRE_COMPACT_TEXT')
    expect(compactedSnap.plain).toContain('POST_COMPACT_ACTIVE_TURN')

    // 5. /teams is registered, 60-col SearchBox windows long queries without wrapping rounded border, and Doctor has single Esc hint
    expect(getCommandByName('teams')).toBeDefined()

    const sb60 = renderToScreenSnapshot(
      <App>
        <SearchBox
          query={'very-long-search-query-segment-'.repeat(4)}
          matchCount={12}
          activeMatchIndex={2}
          isFocused={true}
        />
      </App>,
      { columns: 60, rows: 8 },
    )
    const nonEmptySbLines = sb60.plain
      .split('\n')
      .map(l => l.trimEnd())
      .filter(Boolean)
    expect(nonEmptySbLines.length).toBe(3) // Top border, 1 content line, bottom border!
    expect(sb60.plain).toContain('3/12')

    const docSnap = renderToScreenSnapshot(
      <App>
        <Doctor onDone={() => {}} />
      </App>,
      { columns: 88, rows: 22 },
    )
    expect(docSnap.plain).toContain('Everything looks healthy!')
    expect(docSnap.plain).not.toContain('Press Esc to return to REPL')
  })

  test('25. Step 6 v1 1:1 parity: child keybinding precedence over Global, pure 16-color ANSI palettes, Dialog/AskUserQuestion safe on "n", mid-string SelectInputOption cursor edit, single-space footer separators, narrow MarkdownTable vertical cards, and real-file FileEditToolDiff line numbers', async () => {
    // 1. Child ThemePicker Ctrl+T beats parent Global app:toggleTodos
    let globalToggleTodosFired = 0
    function GlobalAndThemeHarness(): React.ReactNode {
      useKeybinding(
        'app:toggleTodos',
        () => {
          globalToggleTodosFired++
        },
        { context: 'Global' },
      )
      return (
        <ThemePicker
          onSelect={() => {}}
          onCancel={() => {}}
          persistSyntaxToggle={false}
        />
      )
    }
    const ktStreams = createStreams(88, 28)
    const ktStore = createAppStateStore()
    const ktInst = render(
      <App store={ktStore}>
        <GlobalAndThemeHarness />
      </App>,
      ktStreams,
    )
    ktInst.flush()
    expect(ktInst.ink.getPlainScreenLines().join('\n')).toContain(
      'ctrl+t to disable',
    )
    ktStreams.stdin.write('\x14') // Ctrl+T
    await waitFor(
      () =>
        ktInst.ink
          .getPlainScreenLines()
          .join('\n')
          .includes('Syntax highlighting disabled'),
      () => ktInst.ink.getPlainScreenLines().join('\n'),
    )
    expect(globalToggleTodosFired).toBe(0)
    ktInst.unmount()

    // 2. light-ansi and dark-ansi palettes contain zero rgb(...) tokens
    for (const ansiName of ['light-ansi', 'dark-ansi'] as const) {
      const palette = getTheme(ansiName)
      for (const [token, val] of Object.entries(palette)) {
        expect(`${ansiName}.${token}=${val}`).not.toContain('rgb(')
      }
    }

    // 3. Dialog and multi-question AskUserQuestionDialog do NOT dismiss on 'n'
    let dialogCancelled = false
    const dgStreams = createStreams(80, 18)
    const dgInst = render(
      <App>
        <Dialog
          title="Safe Dialog"
          onCancel={() => {
            dialogCancelled = true
          }}
        >
          <ThemedText>Pressing n must not close me</ThemedText>
        </Dialog>
      </App>,
      dgStreams,
    )
    dgInst.flush()
    dgStreams.stdin.write('n')
    dgInst.flush()
    expect(dialogCancelled).toBe(false)
    dgStreams.stdin.write('\x1b')
    await waitFor(() => dialogCancelled)
    expect(dialogCancelled).toBe(true)
    dgInst.unmount()

    let askCancelled = false
    const aqStreams = createStreams(88, 24)
    const aqInst = render(
      <App>
        <AskUserQuestionDialog
          request={
            {
              id: 'aq-step6',
              toolName: 'AskUserQuestion',
              toolUseId: 'tu-aq-step6',
              input: {
                questions: [
                  {
                    header: 'Runtime',
                    question: 'Which runtime?',
                    options: [
                      { label: 'Bun', description: 'Fast JS runtime' },
                      { label: 'Node', description: 'Classic runtime' },
                    ],
                  },
                  {
                    header: 'Format',
                    question: 'Which format?',
                    options: [
                      { label: 'ESM', description: 'ES Modules' },
                      { label: 'CJS', description: 'CommonJS' },
                    ],
                  },
                ],
              },
            } as unknown as InteractivePermissionRequest
          }
          onResolve={res => {
            if (res.behavior === 'deny') {
              askCancelled = true
            }
          }}
        />
      </App>,
      aqStreams,
    )
    aqInst.flush()
    expect(aqInst.ink.getPlainScreenLines().join('\n')).toContain('□ Runtime')
    expect(aqInst.ink.getPlainScreenLines().join('\n')).toContain('□ Format')
    aqStreams.stdin.write('n')
    aqInst.flush()
    expect(askCancelled).toBe(false)
    aqStreams.stdin.write('\t')
    aqInst.flush()
    expect(aqInst.ink.getPlainScreenLines().join('\n')).toContain(
      'Which format?',
    )
    aqInst.unmount()

    // 4. Select type: 'input' option supports Left-arrow cursor movement & mid-string insertion
    let submittedInline = ''
    function ControlledInputSelectHarness(): React.ReactNode {
      const [text, setText] = React.useState('')
      return (
        <Select<string>
          options={[
            { label: 'Approve', value: 'yes' },
            {
              type: 'input',
              label: 'Feedback',
              value: 'feedback',
              placeholder: 'Type feedback…',
              inputValue: text,
              onInputChange: setText,
              onInputSubmit: v => {
                submittedInline = v
              },
            },
          ]}
        />
      )
    }
    const siStreams = createStreams(80, 16)
    const siInst = render(
      <App>
        <ControlledInputSelectHarness />
      </App>,
      siStreams,
    )
    siInst.flush()
    siStreams.stdin.write('2')
    await waitFor(
      () => siInst.ink.getPlainScreenLines().join('\n').includes('❯ 2.'),
      () => siInst.ink.getPlainScreenLines().join('\n'),
    )
    for (const ch of ['a', 'c']) {
      siStreams.stdin.write(ch)
      siInst.flush()
    }
    siStreams.stdin.write('\x1b[D') // Left arrow between 'a' and 'c'
    siInst.flush()
    siStreams.stdin.write('b')
    siInst.flush()
    siStreams.stdin.write('\r')
    siInst.flush()
    expect(submittedInline).toBe('abc')
    siInst.unmount()

    // 5. PromptInputFooterLeftSide single-space separators + Vim NORMAL hints, narrow MarkdownTable vertical cards, and FileEditToolDiff real disk line numbers
    const footerSnap = renderToScreenSnapshot(
      <App>
        <PromptInputFooterLeftSide
          vimEnabled={true}
          vimMode="NORMAL"
          mode="prompt"
          permissionMode="acceptEdits"
          suppressHint={false}
          isLoading={false}
        />
      </App>,
      { columns: 100, rows: 6 },
    )
    expect(footerSnap.plain).toContain('-- NORMAL --')
    expect(footerSnap.plain).toContain('accept edits')
    expect(footerSnap.plain).not.toContain(' ·  ')

    const narrowTableSnap = renderToScreenSnapshot(
      <App>
        <Markdown width={24}>
          {'| ColumnA | ColumnB | ColumnC |\n| --- | --- | --- |\n| AlphaValue | BetaValue | GammaValue |'}
        </Markdown>
      </App>,
      { columns: 28, rows: 12 },
    )
    expect(narrowTableSnap.plain).toContain('ColumnA: AlphaValue')
    expect(narrowTableSnap.plain).toContain('ColumnB: BetaValue')

    const realDiskFile = join(workDir, 'offset_demo.ts')
    writeFileSync(
      realDiskFile,
      [
        '// line 1',
        '// line 2',
        '// line 3',
        '// line 4',
        '// line 5',
        '// line 6',
        '// line 7',
        '// line 8',
        '// line 9',
        'const targetLineTen = 10',
        'export default targetLineTen',
      ].join('\n'),
      'utf8',
    )
    const diffSnap = renderToScreenSnapshot(
      <App>
        <FileEditToolDiff
          filePath={realDiskFile}
          oldString="const targetLineTen = 10"
          newString="const targetLineTen = 42"
          width={72}
        />
      </App>,
      { columns: 76, rows: 10 },
    )
    expect(diffSnap.plain).toContain('10')
    expect(diffSnap.plain).toContain('const targetLineTen = 42')
  })

  test('26. Deep v1 1:1 parity: nested dim/bold SGR restoration, centered Divider title, $HOME session trust state, keybinding space/arrow parsing & full template, streaming CollapsedReadSearch, #memory/diagnostics/WebFetch/MCP tool views, 2-step /export with Esc back, /context agents+skills, and workspace GlobalSearchDialog', async () => {
    // 1. Nested <ThemedText bold> inside <ThemedText dimColor> preserves dim attribute on trailing text
    const sgrSnap = renderToScreenSnapshot(
      <App>
        <ThemedText dimColor>
          prefix <ThemedText bold>KEY</ThemedText> trailing
        </ThemedText>
      </App>,
      { columns: 50, rows: 4 },
    )
    expect(sgrSnap.plain).toContain('prefix KEY trailing')
    // Verify cell for 't' in 'trailing' still has dim style bit or SGR \x1b[2m active
    const trailingIdx = sgrSnap.ansi.indexOf('trailing')
    expect(trailingIdx).toBeGreaterThan(0)
    const beforeTrailing = sgrSnap.ansi.slice(0, trailingIdx)
    expect(beforeTrailing.lastIndexOf('\x1b[2m')).toBeGreaterThan(
      beforeTrailing.lastIndexOf('\x1b[22m'),
    )

    // 2. Centered Divider title
    const divSnap = renderToScreenSnapshot(
      <App>
        <Divider width={30} title="Title" />
      </App>,
      { columns: 40, rows: 4 },
    )
    const divLine = divSnap.plain.split('\n')[0] ?? ''
    const titlePos = divLine.indexOf(' Title ')
    expect(titlePos).toBeGreaterThanOrEqual(10) // Centered (~11), never pinned at 2

    // 3. $HOME TrustDialog accept sets sessionTrustAccepted = true in memory
    expect(getSessionTrustAccepted()).toBe(false)
    const tdStreams = createStreams(80, 18)
    let homeTrusted = false
    const tdInst = render(
      <App>
        <TrustDialog
          cwd={homedir()}
          persist={true}
          onTrust={() => {
            homeTrusted = true
          }}
          onReject={() => {}}
        />
      </App>,
      tdStreams,
    )
    tdInst.flush()
    tdStreams.stdin.write('\r')
    await waitFor(() => homeTrusted)
    expect(getSessionTrustAccepted()).toBe(true)
    tdInst.unmount()

    // 4. Keybinding space/arrow parsing & full template generation without ctrl+c/ctrl+d
    expect(parseChord(' ')?.[0]?.key).toBe('space')
    expect(parseChord('↑')?.[0]?.key).toBe('up')
    const tmpl = createKeybindingsTemplate()
    expect(tmpl.bindings.length).toBeGreaterThan(8)
    const allTemplateKeys = tmpl.bindings.flatMap(b => Object.keys(b.bindings))
    expect(allTemplateKeys).not.toContain('ctrl+c')
    expect(allTemplateKeys).not.toContain('ctrl+d')

    // 5. Streaming CollapsedReadSearchView, #memory UserMessage, diagnostics AttachmentMessage, WebFetch & multi-line MCP tool result
    const activeGroupSnap = renderToScreenSnapshot(
      <App>
        <CollapsedReadSearchView
          isActive={true}
          group={{
            kind: 'collapsed_read_search',
            id: 'grp-1',
            messages: [],
            readCount: 2,
            searchCount: 1,
            listCount: 0,
            toolNames: ['Read', 'Read', 'Grep'],
          }}
        />
      </App>,
      { columns: 80, rows: 6 },
    )
    expect(activeGroupSnap.plain).toContain(
      'Reading 2 files, searching for 1 pattern…',
    )

    const memMsg = createUserMessage({
      content: '<user-memory-input>Prefer bun test over vitest</user-memory-input>',
    })
    const diagAtt = {
      type: 'attachment' as const,
      uuid: '00000000-0000-4000-8000-000000000123' as `${string}-${string}-${string}-${string}-${string}`,
      timestamp: new Date().toISOString(),
      attachment: {
        type: 'diagnostics',
        isNew: true,
        files: [
          {
            uri: 'file:///demo.ts',
            diagnostics: [{ message: 'err1' }, { message: 'err2' }],
          },
        ],
      },
    }
    const transcriptSnap = renderToScreenSnapshot(
      <App>
        <Messages
          messages={[memMsg, diagAtt as never]}
          columns={80}
          viewportHeight={16}
          fullscreen={false}
          verbose={false}
        />
      </App>,
      { columns: 80, rows: 16 },
    )
    expect(transcriptSnap.plain).toContain('# Prefer bun test over vitest')
    expect(transcriptSnap.plain).toContain('Saved to memory')
    expect(transcriptSnap.plain).toContain('2 new diagnostics in 1 file')

    const wfSnap = renderToScreenSnapshot(
      <App>
        <ToolResultMessageView
          toolName="WebFetch"
          input={{ url: 'https://example.com' }}
          result={{
            type: 'tool_result',
            tool_use_id: 'tu-wf',
            content: 'x'.repeat(2048),
          }}
          toolUseResult={{ bytes: 2048, code: 200, codeText: 'OK' }}
        />
      </App>,
      { columns: 80, rows: 6 },
    )
    expect(wfSnap.plain).toContain('Received 2.0 KB (200 OK)')
    expect(wfSnap.plain).not.toContain('xxxxxx')

    const mcpResSnap = renderToScreenSnapshot(
      <App>
        {renderMcpToolResultMessage({
          isError: false,
          content: [
            { type: 'text', text: 'First MCP line\nSecond MCP line' },
            {
              type: 'image',
              source: { type: 'base64', media_type: 'image/png', data: 'AA==' },
            },
          ],
        })}
      </App>,
      { columns: 80, rows: 8 },
    )
    expect(mcpResSnap.plain).toContain('First MCP line')
    expect(mcpResSnap.plain).toContain('Second MCP line')
    expect(mcpResSnap.plain).toContain('[Image]')

    // 6. 2-step ExportDialog (Save to file -> Esc steps back to method list), ContextVisualization agents/skills, and workspace GlobalSearchDialog
    const exStreams = createStreams(80, 18)
    let exCancelled = false
    const exInst = render(
      <App>
        <ExportDialog
          messages={[createUserMessage({ content: 'Hello export' })]}
          onDone={() => {}}
          onCancel={() => {
            exCancelled = true
          }}
        />
      </App>,
      exStreams,
    )
    const exScreen = () => {
      exInst.flush()
      return exInst.ink.getPlainScreenLines().join('\n')
    }
    expect(exScreen()).toContain('Copy to clipboard')
    expect(exScreen()).toContain('Save to file')
    exStreams.stdin.write('2') // Select #2 Save to file
    await waitFor(() => exScreen().includes('File:'), exScreen)
    exStreams.stdin.write('\x1b') // Esc steps back to method picker without closing dialog!
    await waitFor(() => exScreen().includes('Copy to clipboard'), exScreen)
    expect(exCancelled).toBe(false)
    exInst.unmount()

    const ctxBreakdown = await analyzeContextBreakdown({
      messages: [createUserMessage({ content: 'Test context' })],
      agents: [{ agentType: 'db-reviewer', whenToUse: 'Review SQL migrations' }],
      skills: [{ name: 'deploy-check', description: 'Verify release checklist' }],
    })
    const ctxSnap = renderToScreenSnapshot(
      <App>
        <ContextVisualization
          breakdown={ctxBreakdown}
          onClose={() => {}}
        />
      </App>,
      { columns: 92, rows: 32 },
    )
    expect(ctxSnap.plain).toContain('Custom agents')
    expect(ctxSnap.plain).toContain('db-reviewer')
    expect(ctxSnap.plain).toContain('Skills')
    expect(ctxSnap.plain).toContain('deploy-check')

    const wsSearchFile = join(workDir, 'needle_target.ts')
    writeFileSync(
      wsSearchFile,
      'export const UNIQUE_WORKSPACE_NEEDLE = 777\n',
      'utf8',
    )
    const gsStreams = createStreams(88, 22)
    let insertedRef = ''
    const gsInst = render(
      <App>
        <GlobalSearchDialog
          messages={[]}
          cwd={workDir}
          onSelectMessageIndex={() => {}}
          onInsertFileRef={ref => {
            insertedRef = ref
          }}
          onCancel={() => {}}
        />
      </App>,
      gsStreams,
    )
    const gsScreen = () => {
      gsInst.flush()
      return gsInst.ink.getPlainScreenLines().join('\n')
    }
    for (const ch of 'UNIQUE_WORKSPACE_NEEDLE') {
      gsStreams.stdin.write(ch)
      gsInst.flush()
    }
    await waitFor(() => gsScreen().includes('needle_target.ts:1'), gsScreen)
    gsStreams.stdin.write('\r')
    gsInst.flush()
    expect(insertedRef).toBe('@needle_target.ts#L1')
    gsInst.unmount()
  })
})
