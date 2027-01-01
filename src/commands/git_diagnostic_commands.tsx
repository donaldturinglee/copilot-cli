import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import React from 'react'
import { Select } from '../components/custom_select/select.js'
import { Dialog } from '../components/design_system/dialog.js'
import { useTheme } from '../components/design_system/theme_provider.js'
import { DiffDialog } from '../components/diff/diff_dialog.js'
import { Feedback } from '../components/feedback.js'
import { HelpDialog } from '../components/help_v2/help_dialog.js'
import { SettingsPane } from '../components/settings/settings_pane.js'
import { ThemePicker } from '../components/theme_picker.js'
import { getMacroVersion } from '../constants/version.js'
import {
  getUserKeybindingsPath,
  reloadKeybindingsNow,
} from '../keybindings/load_user_bindings.js'
import { formatKeybindingsTemplateJson } from '../keybindings/template.js'
import { Doctor } from '../screens/doctor.js'
import type { Command } from '../types/command.js'
import type { AgentColorName } from '../types/forward.js'
import { saveGlobalConfig } from '../utilities/config.js'
import {
  formatDoctorReportText,
  runDoctorDiagnostics,
} from '../utilities/doctor_diagnostic.js'
import { openFileInExternalEditor } from '../utilities/editor.js'
import { getClaudeConfigHomeDir } from '../utilities/env_utils.js'
import { getReleaseNotes } from '../utilities/release_notes.js'
import { applySettingsChange } from '../utilities/settings/apply_settings_change.js'
import { updateSettingsForSource } from '../utilities/settings/settings.js'
import { runTerminalSetup } from '../utilities/terminal_setup/index.js'
import { isValidThemeSetting, THEME_NAMES } from '../utilities/theme.js'
import {
  makeLocalCommand,
  makeLocalJsxCommand,
  makePromptCommand,
} from './registry.js'
import { getCommandRuntime } from './session_commands.js'

function DirectThemeApplier({
  targetTheme,
  onApplied,
}: {
  targetTheme: string
  onApplied: () => void
}): React.ReactNode {
  const [, setTheme] = useTheme()
  React.useEffect(() => {
    setTheme(targetTheme as never)
    onApplied()
  }, [onApplied, setTheme, targetTheme])
  return null
}

const SESSION_COLORS: readonly AgentColorName[] = [
  'red',
  'blue',
  'green',
  'yellow',
  'purple',
  'orange',
  'pink',
  'cyan',
]
const COLOR_RESET_ALIASES = new Set([
  'default',
  'reset',
  'none',
  'gray',
  'grey',
])

export const GIT_DIAGNOSTIC_COMMANDS: Command[] = [
  makeLocalJsxCommand({
    name: 'diff',
    description: 'Inspect unstaged git diff in an interactive file viewer',
    call: async onDone => (
      <DiffDialog onClose={() => onDone(undefined, { display: 'skip' })} />
    ),
  }),

  makeLocalJsxCommand({
    name: 'help',
    aliases: ['?'],
    description: 'Show available slash commands, shortcuts, and tips',
    immediate: true,
    call: async (onDone, context) => {
      const commands = getCommandRuntime(context).getAllCommands?.() ?? []
      return (
        <HelpDialog
          commands={commands}
          onClose={() => onDone(undefined, { display: 'skip' })}
        />
      )
    },
  }),

  makeLocalJsxCommand({
    name: 'status',
    description: 'Display current session, provider, model, MCP, and workspace status',
    immediate: true,
    call: async (onDone, context) => (
      <SettingsPane
        defaultTab="Status"
        context={context}
        onClose={onDone}
      />
    ),
  }),

  makeLocalJsxCommand({
    name: 'doctor',
    description: 'Run environment, settings, keybindings, and workspace health checks',
    immediate: true,
    call: async (onDone, _context, args) => {
      const report = runDoctorDiagnostics()
      if (args.trim() === '--text') {
        onDone(formatDoctorReportText(report))
        return null
      }
      return <Doctor report={report} onDone={summary => onDone(summary)} />
    },
  }),

  makeLocalJsxCommand({
    name: 'theme',
    description: 'Choose terminal color theme with live preview',
    argumentHint: `[${THEME_NAMES.join('|')}|auto]`,
    immediate: true,
    call: async (onDone, _context, args) => {
      const explicit = args.trim().toLowerCase()
      if (explicit) {
        if (!isValidThemeSetting(explicit)) {
          onDone(
            `Unknown theme "${explicit}". Available themes: ${THEME_NAMES.join(', ')}, auto.`,
          )
          return null
        }
        saveGlobalConfig(prev => ({
          ...prev,
          theme: explicit as typeof prev.theme,
        }))
        return (
          <DirectThemeApplier
            targetTheme={explicit}
            onApplied={() => onDone(`Theme set to "${explicit}".`)}
          />
        )
      }
      return (
        <ThemePicker
          onSelect={theme => {
            saveGlobalConfig(prev => ({ ...prev, theme }))
            onDone(`Theme set to "${theme}".`)
          }}
          onCancel={() => onDone(undefined, { display: 'skip' })}
        />
      )
    },
  }),

  makeLocalJsxCommand({
    name: 'color',
    description: 'Set or reset the prompt bar accent color for this session',
    argumentHint: '[color | default]',
    immediate: true,
    call: async (onDone, context, args) => {
      const runtime = getCommandRuntime(context)
      const raw = args.trim().toLowerCase()

      const applyColor = (next: AgentColorName | undefined) => {
        runtime.setAppState?.(prev => {
          const prevCtx = (
            prev.standaloneAgentContext &&
            typeof prev.standaloneAgentContext === 'object'
              ? prev.standaloneAgentContext
              : {}
          ) as { name?: string; color?: AgentColorName }
          return {
            ...prev,
            standaloneAgentContext: {
              ...prevCtx,
              name: prevCtx.name ?? '',
              color: next,
            },
          }
        })
        onDone(
          next
            ? `Session color set to: ${next}`
            : 'Session color reset to default.',
        )
      }

      if (!raw) {
        return (
          <Dialog
            title="Session Prompt Color (/color)"
            subtitle="Choose a prompt bar accent color for this session"
            overlayId="session-color-picker"
            onCancel={() => onDone(undefined, { display: 'skip' })}
          >
            <Select
              options={[
                { label: 'Default (theme accent)', value: 'default' },
                ...SESSION_COLORS.map(c => ({
                  label: c.charAt(0).toUpperCase() + c.slice(1),
                  value: c,
                })),
              ]}
              onChange={val => {
                if (val === 'default') applyColor(undefined)
                else applyColor(val as AgentColorName)
              }}
              onCancel={() => onDone(undefined, { display: 'skip' })}
            />
          </Dialog>
        )
      }

      if (COLOR_RESET_ALIASES.has(raw)) {
        applyColor(undefined)
        return null
      }

      if (!(SESSION_COLORS as readonly string[]).includes(raw)) {
        onDone(
          `Invalid color "${raw}". Available colors: ${SESSION_COLORS.join(', ')}, default`,
        )
        return null
      }

      applyColor(raw as AgentColorName)
      return null
    },
  }),

  makeLocalCommand({
    name: 'vim',
    description: 'Toggle 11-state Vim editing mode in the REPL input box',
    argumentHint: '[on|off]',
    immediate: true,
    call: async (args, context) => {
      const arg = args.trim().toLowerCase()
      const explicit = arg === 'on' ? true : arg === 'off' ? false : undefined
      const enabled =
        getCommandRuntime(context).onToggleVim?.(explicit) ??
        (explicit ?? true)
      saveGlobalConfig(prev => ({
        ...prev,
        editorMode: enabled ? 'vim' : 'normal',
      }))
      return {
        type: 'text',
        value: `Vim editing mode ${enabled ? 'enabled (NORMAL/INSERT)' : 'disabled (standard readline)'}.`,
      }
    },
  }),

  makeLocalCommand({
    name: 'keybindings',
    description: 'Scaffold and open user keybindings.json customization config',
    call: async () => {
      const kbPath = getUserKeybindingsPath()
      let created = false
      if (!existsSync(kbPath)) {
        try {
          mkdirSync(dirname(kbPath), { recursive: true })
          writeFileSync(kbPath, formatKeybindingsTemplateJson(), {
            encoding: 'utf8',
            flag: 'wx',
          })
          created = true
        } catch {
          // Ignore write errors in read-only sandboxes
        }
      }
      const opened = openFileInExternalEditor(kbPath)
      if (opened.ok) {
        reloadKeybindingsNow(kbPath)
        return {
          type: 'text',
          value: `Opened and reloaded ${kbPath} (19 contexts supported; set action to null to unbind).`,
        }
      }
      return {
        type: 'text',
        value: `${created ? 'Created' : 'Customize keybindings in'} ${kbPath} (19 contexts supported; set action to null to unbind).`,
      }
    },
  }),

  makeLocalCommand({
    name: 'terminal-setup',
    description: 'Auto-configure Shift+Enter multiline keybindings and terminal backups',
    argumentHint: '[--dry-run | --restore | <terminal>]',
    call: async args => ({
      type: 'text',
      value: await runTerminalSetup(args),
    }),
  }),

  makeLocalCommand({
    name: 'release-notes',
    description: 'Show highlights for the current Copilot CLI release',
    call: async () => {
      const notes = getReleaseNotes()
      const text = notes
        .map(
          n =>
            `v${n.version}\n${n.highlights.map(h => `  • ${h}`).join('\n')}`,
        )
        .join('\n\n')
      return { type: 'text', value: text }
    },
  }),

  makeLocalJsxCommand({
    name: 'feedback',
    description: 'Submit feedback or report an issue',
    call: async onDone => (
      <Feedback
        onSubmit={note => {
          const feedbackPath = join(getClaudeConfigHomeDir(), 'feedback.jsonl')
          try {
            mkdirSync(dirname(feedbackPath), { recursive: true })
            appendFileSync(
              feedbackPath,
              `${JSON.stringify({
                timestamp: new Date().toISOString(),
                version: getMacroVersion(),
                note,
              })}\n`,
              'utf8',
            )
          } catch {
            // Non-fatal in read-only test dirs
          }
          onDone(`Feedback recorded to ${feedbackPath} (${note.length} chars). Thank you!`)
        }}
        onCancel={() => onDone(undefined, { display: 'skip' })}
      />
    ),
  }),

  makeLocalCommand({
    name: 'brief',
    description: 'Toggle brief compact output display mode',
    call: async (_args, context) => {
      const runtime = getCommandRuntime(context)
      const next = !Boolean(runtime.getAppState?.().isBriefOnly)
      runtime.setAppState?.(prev => ({ ...prev, isBriefOnly: next }))
      return {
        type: 'text',
        value: `Brief mode ${next ? 'enabled' : 'disabled'}.`,
      }
    },
  }),

  makePromptCommand({
    name: 'security-review',
    description: 'Perform a security audit on recent changes in this repository',
    template:
      'Perform a focused security review of recent changes in this repository: inspect authentication, authorization, injection vectors, path traversal, command execution, and secret handling.',
  }),

  makePromptCommand({
    name: 'commit',
    description: 'Stage changes and craft a clean commit message',
    argumentHint: '[message hint]',
    template:
      'Inspect `git status` and `git diff`, draft a concise conventional commit message summarizing the changes, and commit after confirming no unintended files are staged.',
  }),

  makePromptCommand({
    name: 'commit-push-pr',
    description: 'Commit staged changes, push branch, and open a pull request',
    argumentHint: '[pr title]',
    template:
      'Create a clean commit for the current changes, push the current branch to origin, and draft/open a pull request with a clear summary and test plan.',
  }),

  makeLocalCommand({
    name: 'version',
    description: 'Print Copilot CLI version',
    immediate: true,
    call: async () => ({
      type: 'text',
      value: `Copilot CLI v${getMacroVersion()}`,
    }),
  }),

  makeLocalCommand({
    name: 'sandbox-toggle',
    description: 'Quickly toggle OS sandbox enforcement on/off',
    call: async (_args, context) => {
      const runtime = getCommandRuntime(context)
      const current = Boolean(runtime.getAppState?.().settings.sandbox?.enabled)
      const next = !current
      updateSettingsForSource('userSettings', {
        sandbox: { enabled: next },
      })
      if (runtime.setAppState) {
        applySettingsChange('userSettings', runtime.setAppState)
      }
      return {
        type: 'text',
        value: `OS sandbox ${next ? 'enabled' : 'disabled'}.`,
      }
    },
  }),
]
