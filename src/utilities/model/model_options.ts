/**
 * Builds selectable `/model` picker options tailored to the active API
 * provider, custom environment overrides, and enterprise `availableModels`.
 */

import type { ModelOption } from '../../types/forward.js'
import { getGlobalConfig } from '../config.js'
import { getPresetsForProvider } from './configs.js'
import {
  getDefaultHaikuModel,
  getDefaultMainLoopModel,
  getDefaultOpusModel,
  getDefaultSonnetModel,
  getPublicModelName,
  resolveProviderTierModel,
} from './model.js'
import { isModelAllowed } from './model_allowlist.js'
import { getApiProvider, isAnthropicProvider } from './providers.js'

export interface SelectableModelOption {
  value: string | null
  label: string
  description?: string
}

export function getModelOptions(
  currentModel?: string | null,
): SelectableModelOption[] {
  const options: SelectableModelOption[] = []
  const provider = getApiProvider()
  const defaultModelName = getPublicModelName(getDefaultMainLoopModel())

  options.push({
    value: null,
    label: 'Default (recommended)',
    description: `Use the default model (${defaultModelName})`,
  })

  if (isAnthropicProvider(provider)) {
    options.push(
      {
        value: 'sonnet',
        label: getPublicModelName(getDefaultSonnetModel()),
        description: 'Balanced coding and agentic performance',
      },
      {
        value: 'opus',
        label: getPublicModelName(getDefaultOpusModel()),
        description: 'Highest reasoning capability for complex tasks',
      },
      {
        value: 'haiku',
        label: getPublicModelName(getDefaultHaikuModel()),
        description: 'Fastest and most cost-efficient',
      },
    )
  } else {
    const presets = getPresetsForProvider(provider)
    if (presets.length > 0) {
      for (const preset of presets) {
        options.push({
          value: preset.id,
          label: preset.label,
          description: preset.description,
        })
      }
    } else {
      options.push(
        {
          value: 'balanced',
          label: `Balanced (${getPublicModelName(resolveProviderTierModel('balanced'))})`,
          description: 'Balanced coding model for active provider',
        },
        {
          value: 'reasoning',
          label: `Reasoning (${getPublicModelName(resolveProviderTierModel('reasoning'))})`,
          description: 'Reasoning model for active provider',
        },
        {
          value: 'fast',
          label: `Fast (${getPublicModelName(resolveProviderTierModel('fast'))})`,
          description: 'Fast auxiliary model for active provider',
        },
      )
    }
  }

  const customOption =
    process.env.COPILOT_CLI_CUSTOM_MODEL_OPTION ??
    process.env.ANTHROPIC_CUSTOM_MODEL_OPTION
  if (customOption) {
    options.push({
      value: customOption,
      label:
        process.env.COPILOT_CLI_CUSTOM_MODEL_OPTION_NAME ??
        process.env.ANTHROPIC_CUSTOM_MODEL_OPTION_NAME ??
        customOption,
      description:
        process.env.COPILOT_CLI_CUSTOM_MODEL_OPTION_DESCRIPTION ??
        process.env.ANTHROPIC_CUSTOM_MODEL_OPTION_DESCRIPTION ??
        'Custom model option',
    })
  }

  const cachedAdditional: ModelOption[] =
    getGlobalConfig().additionalModelOptionsCache ?? []
  for (const extra of cachedAdditional) {
    if (!options.some(opt => opt.value === extra.value)) {
      options.push(extra)
    }
  }

  if (currentModel && !options.some(opt => opt.value === currentModel)) {
    options.push({
      value: currentModel,
      label: getPublicModelName(currentModel),
      description: 'Currently configured model',
    })
  }

  return options.filter(opt => opt.value === null || isModelAllowed(opt.value))
}
