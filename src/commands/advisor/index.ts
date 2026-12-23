/**
 * `/advisor` slash command supporting:
 * - `/advisor`                -> display active `advisorModel` from `AppState`
 * - `/advisor off`            -> clear `advisorModel`
 * - `/advisor <model-id>`     -> configure and persist `advisorModel`
 * - `/advisor ask <question>` -> consult the active advisor model via `consultAdvisor`
 */

import type { AppState } from '../../state/app_state_store.js'
import type { Command, LocalJsxCommandContext } from '../../types/command.js'
import type { Message } from '../../types/message.js'
import { consultAdvisor, isValidAdvisorModel } from '../../utilities/advisor.js'
import { parseUserSpecifiedModel } from '../../utilities/model/model.js'
import { applySettingsChange } from '../../utilities/settings/apply_settings_change.js'
import { updateSettingsForSource } from '../../utilities/settings/settings.js'
import type { SideQueryOptions } from '../../utilities/side_query.js'
import { makeLocalCommand } from '../registry.js'

type AdvisorCommandRuntime = {
  getAppState?: () => AppState
  setAppState?: (updater: (prev: AppState) => AppState) => void
}

function summarizeRecentContext(messages: readonly Message[]): string | undefined {
  const lines: string[] = []
  const recent = messages.slice(-6)
  for (const msg of recent) {
    if (msg.type === 'user') {
      const content = msg.message.content
      const text =
        typeof content === 'string'
          ? content
          : Array.isArray(content)
            ? content
                .filter(b => b.type === 'text')
                .map(b => ('text' in b && typeof b.text === 'string' ? b.text : ''))
                .join(' ')
            : ''
      if (text.trim()) {
        lines.push(`User: ${text.trim().slice(0, 400)}`)
      }
    } else if (msg.type === 'assistant') {
      const content = msg.message.content
      const text = Array.isArray(content)
        ? content
            .filter(b => b.type === 'text')
            .map(b => ('text' in b && typeof b.text === 'string' ? b.text : ''))
            .join(' ')
        : ''
      if (text.trim()) {
        lines.push(`Assistant: ${text.trim().slice(0, 400)}`)
      }
    }
  }
  return lines.length > 0 ? lines.join('\n') : undefined
}

function getClientFactoryOverride(
  context: LocalJsxCommandContext,
): SideQueryOptions['clientFactoryOverride'] {
  const opts = context.options as Record<string, unknown> | undefined
  const candidate = opts?.advisorClientFactoryOverride
  return typeof candidate === 'function'
    ? (candidate as SideQueryOptions['clientFactoryOverride'])
    : undefined
}

export const advisorCommand: Command = makeLocalCommand({
  name: 'advisor',
  description:
    'Configure or consult a secondary advisor model (/advisor [model-id | off | ask <question>])',
  argumentHint: '[model-id | off | ask <question>]',
  call: async (args, context) => {
    const runtime = context as unknown as AdvisorCommandRuntime
    const state = runtime.getAppState?.()
    const trimmed = args.trim()

    if (!trimmed) {
      const current = state?.advisorModel ?? state?.settings.advisorModel
      return {
        type: 'text',
        value: current
          ? `Active advisor model: ${current}. Use "/advisor ask <question>" to consult or "/advisor off" to disable.`
          : 'No advisor model configured. Usage: /advisor <model-id> | /advisor off | /advisor ask <question>',
      }
    }

    if (trimmed.toLowerCase() === 'off') {
      updateSettingsForSource('userSettings', { advisorModel: undefined })
      if (runtime.setAppState) {
        applySettingsChange('userSettings', runtime.setAppState)
        runtime.setAppState(prev => ({
          ...prev,
          advisorModel: undefined,
        }))
      }
      return {
        type: 'text',
        value: 'Advisor model disabled.',
      }
    }

    if (
      trimmed.toLowerCase() === 'ask' ||
      trimmed.toLowerCase().startsWith('ask ')
    ) {
      const question = trimmed.slice(3).trim()
      if (!question) {
        return {
          type: 'text',
          value: 'Usage: /advisor ask <question>',
        }
      }
      const activeAdvisor = state?.advisorModel ?? state?.settings.advisorModel
      if (!activeAdvisor) {
        return {
          type: 'text',
          value:
            'No advisor model is configured. Set one first with "/advisor <model-id>".',
        }
      }

      try {
        const result = await consultAdvisor({
          advisorModel: activeAdvisor,
          question,
          contextSummary: summarizeRecentContext(context.messages ?? []),
          signal: context.abortController?.signal,
          clientFactoryOverride: getClientFactoryOverride(context),
        })
        return {
          type: 'text',
          value: `[Advisor (${result.model})]\n${result.advice}`,
        }
      } catch (error) {
        const message =
          error instanceof Error ? error.message : String(error)
        return {
          type: 'text',
          value: `Advisor consultation failed: ${message}`,
        }
      }
    }

    if (!isValidAdvisorModel(trimmed)) {
      return {
        type: 'text',
        value: `Invalid advisor model "${trimmed}". Usage: /advisor <model-id> | /advisor off | /advisor ask <question>`,
      }
    }

    const resolvedModel = parseUserSpecifiedModel(trimmed)
    updateSettingsForSource('userSettings', { advisorModel: resolvedModel })
    if (runtime.setAppState) {
      applySettingsChange('userSettings', runtime.setAppState)
      runtime.setAppState(prev => ({
        ...prev,
        advisorModel: resolvedModel,
      }))
    }

    return {
      type: 'text',
      value: `Advisor model set to ${resolvedModel}.`,
    }
  },
})
