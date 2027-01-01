import React, { useState } from 'react'
import { Select } from '../components/custom_select/select.js'
import { Dialog } from '../components/design_system/dialog.js'
import { ThemedText } from '../components/design_system/themed_text.js'
import { EffortPicker, type EffortChoice } from '../components/effort_picker.js'
import { FastModePicker } from '../components/fast_mode_picker.js'
import {
  LanguagePicker,
  persistPreferredLanguage,
} from '../components/language_picker.js'
import { ModelPicker } from '../components/model_picker.js'
import { OutputStylePicker } from '../components/output_style_picker.js'
import { SettingsPane } from '../components/settings/settings_pane.js'
import { TextInput } from '../components/text_input.js'
import { LIGHTNING_BOLT } from '../constants/figures.js'
import { Box } from '../ink/components/box.js'
import type { Command } from '../types/command.js'
import type { EffortLevel } from '../types/forward.js'
import { saveGlobalConfig } from '../utilities/config.js'
import {
  getDisplayedEffortLevel,
  getEffortLevelDescription,
  getEffortValueDescription,
} from '../utilities/effort.js'
import { getDefaultMainLoopModel } from '../utilities/model/model.js'
import { applySettingsChange } from '../utilities/settings/apply_settings_change.js'
import {
  getInitialSettings,
  updateSettingsForSource,
} from '../utilities/settings/settings.js'
import { makeLocalCommand, makeLocalJsxCommand } from './registry.js'
import { syncProviderForSelectedModel } from './provider/index.js'
import { getCommandRuntime } from './session_commands.js'

const VALID_EFFORTS = new Set<EffortLevel>(['low', 'medium', 'high', 'max'])

function PrivacySettingsDialog({
  onDone,
}: {
  onDone: (msg?: string) => void
}): React.ReactNode {
  const [essentialOnly, setEssentialOnly] = useState(() => {
    const raw = (getInitialSettings() ?? {}) as Record<string, unknown>
    return Boolean(raw.disableNonEssentialTraffic)
  })

  return (
    <Dialog
      title="Privacy & Telemetry Settings (/privacy-settings)"
      subtitle="Control local telemetry and non-essential network traffic"
      overlayId="privacy-settings-dialog"
      onCancel={() => onDone()}
    >
      <Box flexDirection="column" gap={1}>
        <ThemedText>
          Non-essential telemetry:{' '}
          <ThemedText color={essentialOnly ? 'warning' : 'success'} bold>
            {essentialOnly ? 'Disabled (essential API traffic only)' : 'Standard'}
          </ThemedText>
        </ThemedText>
        <Select<'toggle' | 'close'>
          options={[
            {
              label: essentialOnly
                ? 'Enable standard diagnostics'
                : 'Restrict to essential LLM API traffic only',
              value: 'toggle',
              description: 'Persisted in ~/.copilot/settings.json',
            },
            {
              label: 'Close',
              value: 'close',
            },
          ]}
          onChange={choice => {
            if (choice === 'close') {
              onDone()
              return
            }
            const next = !essentialOnly
            setEssentialOnly(next)
            updateSettingsForSource('userSettings', {
              disableNonEssentialTraffic: next ? true : undefined,
            } as Parameters<typeof updateSettingsForSource>[1])
            onDone(
              next
                ? 'Privacy updated: restricted to essential LLM API traffic only.'
                : 'Privacy updated: standard local diagnostics enabled.',
            )
          }}
          onCancel={() => onDone()}
        />
      </Box>
    </Dialog>
  )
}

export const MODEL_SETTINGS_COMMANDS: Command[] = [
  makeLocalJsxCommand({
    name: 'model',
    description: 'Switch the active LLM model for this session',
    argumentHint: '[model-id]',
    call: async (onDone, context, args) => {
      const runtime = getCommandRuntime(context)
      const explicit = args.trim()
      if (explicit) {
        syncProviderForSelectedModel(explicit, runtime.setAppState)
        runtime.setAppState?.(prev => ({
          ...prev,
          mainLoopModelForSession: explicit,
        }))
        onDone(`Model switched to ${explicit}.`)
        return null
      }
      const current =
        runtime.getAppState?.().mainLoopModelForSession ??
        runtime.getAppState?.().mainLoopModel ??
        null
      return (
        <ModelPicker
          currentModel={current}
          onSelect={modelId => {
            syncProviderForSelectedModel(modelId, runtime.setAppState)
            runtime.setAppState?.(prev => ({
              ...prev,
              mainLoopModelForSession: modelId,
            }))
            onDone(`Model switched to ${modelId}.`)
          }}
          onCancel={() => onDone(undefined, { display: 'skip' })}
        />
      )
    },
  }),

  makeLocalJsxCommand({
    name: 'effort',
    description: 'Inspect or set reasoning effort level (low | medium | high | max | auto)',
    argumentHint: '[low|medium|high|max|auto]',
    call: async (onDone, context, args) => {
      const runtime = getCommandRuntime(context)
      const state = runtime.getAppState?.()
      const activeModel =
        state?.mainLoopModelForSession ??
        state?.mainLoopModel ??
        getDefaultMainLoopModel()
      const raw = args.trim().toLowerCase()

      const applyChoice = (choice: EffortChoice) => {
        if (choice === 'auto') {
          runtime.setAppState?.(prev => ({ ...prev, effortValue: undefined }))
          updateSettingsForSource('userSettings', { effortLevel: undefined })
          if (runtime.setAppState) {
            applySettingsChange('userSettings', runtime.setAppState)
          }
          onDone('Effort level set to auto.')
          return
        }
        runtime.setAppState?.(prev => ({ ...prev, effortValue: choice }))
        updateSettingsForSource('userSettings', { effortLevel: choice })
        if (runtime.setAppState) {
          applySettingsChange('userSettings', runtime.setAppState)
        }
        onDone(
          `Set effort level to ${choice}: ${getEffortLevelDescription(choice)}`,
        )
      }

      if (raw === 'help' || raw === '-h' || raw === '--help') {
        onDone(
          'Usage: /effort [low|medium|high|max|auto]\n' +
            '  • low: Fastest responses with minimal reasoning\n' +
            '  • medium: Balanced speed and reasoning depth\n' +
            '  • high: Thorough reasoning for complex tasks\n' +
            '  • max: Maximum reasoning depth\n' +
            '  • auto: Use the default effort level for your model',
        )
        return null
      }

      if (raw === 'current' || raw === 'status') {
        const eff = state?.effortValue
        if (eff === undefined) {
          const level =
            getDisplayedEffortLevel(activeModel, undefined) ?? 'medium'
          onDone(`Effort level: auto (currently ${level})`)
        } else {
          onDone(
            `Current effort level: ${eff} (${getEffortValueDescription(eff)})`,
          )
        }
        return null
      }

      if (!raw) {
        return (
          <EffortPicker
            currentEffort={state?.effortValue}
            model={activeModel}
            onSelect={applyChoice}
            onCancel={() => onDone(undefined, { display: 'skip' })}
          />
        )
      }

      if (raw === 'auto' || raw === 'unset') {
        applyChoice('auto')
        return null
      }

      if (!VALID_EFFORTS.has(raw as EffortLevel)) {
        onDone(
          `Invalid argument "${args.trim()}". Valid options are: low, medium, high, max, auto`,
        )
        return null
      }

      applyChoice(raw as EffortLevel)
      return null
    },
  }),

  makeLocalJsxCommand({
    name: 'fast',
    description: 'Inspect or toggle fast response mode (on | off)',
    argumentHint: '[on|off]',
    call: async (onDone, context, args) => {
      const runtime = getCommandRuntime(context)
      const state = runtime.getAppState?.()
      const current = Boolean(state?.fastMode)
      const activeModel =
        state?.mainLoopModelForSession ??
        state?.mainLoopModel ??
        getDefaultMainLoopModel()
      const arg = args.trim().toLowerCase()

      const applyFast = (next: boolean) => {
        runtime.setAppState?.(prev => ({ ...prev, fastMode: next }))
        updateSettingsForSource('userSettings', {
          fastMode: next ? true : undefined,
        })
        if (runtime.setAppState) {
          applySettingsChange('userSettings', runtime.setAppState)
        }
        onDone(
          next
            ? `${LIGHTNING_BOLT} Fast mode ON (${activeModel})`
            : 'Fast mode OFF',
        )
      }

      if (arg === 'on' || arg === 'off') {
        applyFast(arg === 'on')
        return null
      }

      return (
        <FastModePicker
          initialEnabled={current}
          activeModel={activeModel}
          onConfirm={applyFast}
          onCancel={() =>
            onDone(
              current
                ? `${LIGHTNING_BOLT} Kept Fast mode ON`
                : 'Kept Fast mode OFF',
              { display: 'system' },
            )
          }
        />
      )
    },
  }),

  makeLocalJsxCommand({
    name: 'config',
    aliases: ['settings'],
    description: 'Open unified Status / Config / Usage settings pane',
    immediate: true,
    call: async (onDone, context) => (
      <SettingsPane
        defaultTab="Config"
        context={context}
        onClose={onDone}
      />
    ),
  }),

  makeLocalCommand({
    name: 'statusline',
    description: 'Configure or inspect the external statusline command',
    argumentHint: '[command | off]',
    call: async (args, context) => {
      const cmd = args.trim()
      const runtime = getCommandRuntime(context)
      if (!cmd) {
        const existing = runtime.getAppState?.().settings.statusLine?.command
        return {
          type: 'text',
          value: existing
            ? `Active statusline command: ${existing}`
            : 'No statusline configured. Usage: /statusline <shell-command>',
        }
      }
      if (cmd === 'off') {
        updateSettingsForSource('userSettings', { statusLine: undefined })
        if (runtime.setAppState) {
          applySettingsChange('userSettings', runtime.setAppState)
        }
        return { type: 'text', value: 'Statusline disabled.' }
      }
      updateSettingsForSource('userSettings', {
        statusLine: { type: 'command', command: cmd },
      })
      if (runtime.setAppState) {
        applySettingsChange('userSettings', runtime.setAppState)
      }
      return { type: 'text', value: `Statusline updated to: ${cmd}` }
    },
  }),

  makeLocalJsxCommand({
    name: 'output-style',
    description: 'Switch output response style (default, explanatory, learning, or custom .md)',
    argumentHint: '[style-name]',
    call: async (onDone, context, args) => {
      const runtime = getCommandRuntime(context)
      const explicit = args.trim()
      if (explicit) {
        updateSettingsForSource('userSettings', { outputStyle: explicit })
        if (runtime.setAppState) {
          applySettingsChange('userSettings', runtime.setAppState)
        }
        onDone(`Output style set to "${explicit}".`)
        return null
      }
      const current = runtime.getAppState?.().settings.outputStyle ?? 'default'
      return (
        <OutputStylePicker
          currentStyle={current}
          onSelect={styleName => {
            updateSettingsForSource('userSettings', { outputStyle: styleName })
            if (runtime.setAppState) {
              applySettingsChange('userSettings', runtime.setAppState)
            }
            onDone(`Output style set to "${styleName}".`)
          }}
          onCancel={() => onDone(undefined, { display: 'skip' })}
        />
      )
    },
  }),

  makeLocalCommand({
    name: 'login',
    description: 'Authenticate or configure API credentials',
    argumentHint: '[api-key]',
    call: async (args, context) => {
      const runtime = getCommandRuntime(context)
      const trimmed = args.trim()
      if (trimmed) {
        saveGlobalConfig(prev => ({
          ...prev,
          primaryApiKey: trimmed,
        }))
        context.onChangeApiKey()
        runtime.setAppState?.(prev => ({
          ...prev,
          authVersion: prev.authVersion + 1,
        }))
        return {
          type: 'text',
          value: 'Saved API key credentials to user config.',
        }
      }
      if (runtime.openCommandOverlay && runtime.closeCommandOverlay) {
        function LoginDialog(): React.ReactNode {
          const [keyVal, setKeyVal] = useState('')
          return (
            <Dialog
              title="Configure API Credentials (/login)"
              subtitle="Paste an API key (or run /provider to choose vendor & endpoint)"
              overlayId="login-credentials-dialog"
              onCancel={() =>
                runtime.closeCommandOverlay?.(undefined, { display: 'skip' })
              }
            >
              <Box flexDirection="column" gap={1}>
                <Box flexDirection="row" gap={1}>
                  <ThemedText bold color="suggestion">
                    ❯ Key:
                  </ThemedText>
                  <TextInput
                    value={keyVal}
                    onChange={setKeyVal}
                    mask="*"
                    placeholder="sk-... / AIza..."
                    onSubmit={submitted => {
                      const clean = submitted.trim()
                      if (!clean) {
                        runtime.closeCommandOverlay?.(undefined, {
                          display: 'skip',
                        })
                        return
                      }
                      saveGlobalConfig(prev => ({
                        ...prev,
                        primaryApiKey: clean,
                      }))
                      context.onChangeApiKey()
                      runtime.setAppState?.(prev => ({
                        ...prev,
                        authVersion: prev.authVersion + 1,
                      }))
                      runtime.closeCommandOverlay?.(
                        'Saved API key credentials to user config.',
                      )
                    }}
                  />
                </Box>
              </Box>
            </Dialog>
          )
        }
        runtime.openCommandOverlay(<LoginDialog />)
        context.onChangeApiKey()
        return { type: 'skip' }
      }
      context.onChangeApiKey()
      return {
        type: 'text',
        value:
          'Configure your provider API key (OPENAI_API_KEY, GEMINI_API_KEY, OPENROUTER_API_KEY, or ANTHROPIC_API_KEY) or run /provider to switch providers (including keyless local Ollama / LM Studio / vLLM).',
      }
    },
  }),

  makeLocalCommand({
    name: 'logout',
    description: 'Clear cached session credentials',
    call: async (_args, context) => {
      const runtime = getCommandRuntime(context)
      saveGlobalConfig(prev => ({
        ...prev,
        primaryApiKey: undefined,
      }))
      context.onChangeApiKey()
      runtime.setAppState?.(prev => ({
        ...prev,
        authVersion: prev.authVersion + 1,
      }))
      return {
        type: 'text',
        value: 'Session authentication tokens cleared.',
      }
    },
  }),

  makeLocalJsxCommand({
    name: 'usage',
    description: 'Display session token usage, context utilization, and cost meters',
    immediate: true,
    call: async (onDone, context) => (
      <SettingsPane
        defaultTab="Usage"
        context={context}
        onClose={onDone}
      />
    ),
  }),

  makeLocalJsxCommand({
    name: 'extra-usage',
    description: 'Inspect session budget and usage breakdown',
    isHidden: true,
    call: async (onDone, context) => (
      <SettingsPane
        defaultTab="Usage"
        context={context}
        onClose={onDone}
      />
    ),
  }),

  makeLocalJsxCommand({
    name: 'privacy-settings',
    description: 'Review data privacy and telemetry preferences',
    call: async onDone => (
      <PrivacySettingsDialog
        onDone={msg => onDone(msg, msg ? undefined : { display: 'skip' })}
      />
    ),
  }),

  makeLocalJsxCommand({
    name: 'language',
    description: 'Select preferred response and UI language',
    argumentHint: '[lang-code]',
    call: async (onDone, context, args) => {
      const runtime = getCommandRuntime(context)
      const explicit = args.trim()
      if (explicit) {
        persistPreferredLanguage(explicit)
        if (runtime.setAppState) {
          applySettingsChange('userSettings', runtime.setAppState)
        }
        onDone(`Preferred language set to "${explicit}".`)
        return null
      }
      const current = runtime.getAppState?.().settings.language
      return (
        <LanguagePicker
          currentLanguage={typeof current === 'string' ? current : undefined}
          onSelect={langCode => {
            if (runtime.setAppState) {
              applySettingsChange('userSettings', runtime.setAppState)
            }
            onDone(`Preferred language set to "${langCode}".`)
          }}
          onCancel={() => onDone(undefined, { display: 'skip' })}
        />
      )
    },
  }),
]
