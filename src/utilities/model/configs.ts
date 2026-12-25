/**
 * Canonical model identifier mappings across multi-vendor providers (`anthropic`,
 * `openai`, `openrouter`, `gemini`, `ollama`, `lmstudio`, `vllm`, `local`).
 */

import type { ApiProvider } from './providers.js'

export interface ModelConfig {
  anthropic: string
  openai: string
  openrouter: string
  gemini: string
  ollama: string
  lmstudio: string
  vllm: string
  local: string
}

function createAnthropicModelConfig(id: string): ModelConfig {
  return {
    anthropic: id,
    openai: id,
    openrouter: `anthropic/${id}`,
    gemini: id,
    ollama: id,
    lmstudio: id,
    vllm: id,
    local: id,
  }
}

export const CLAUDE_3_5_HAIKU_CONFIG: ModelConfig = createAnthropicModelConfig(
  'claude-3-5-haiku-20241022',
)

export const CLAUDE_HAIKU_4_5_CONFIG: ModelConfig = createAnthropicModelConfig(
  'claude-haiku-4-5-20251001',
)

export const CLAUDE_3_5_V2_SONNET_CONFIG: ModelConfig =
  createAnthropicModelConfig('claude-3-5-sonnet-20241022')

export const CLAUDE_3_7_SONNET_CONFIG: ModelConfig = createAnthropicModelConfig(
  'claude-3-7-sonnet-20250219',
)

export const CLAUDE_SONNET_4_CONFIG: ModelConfig = createAnthropicModelConfig(
  'claude-sonnet-4-20250514',
)

export const CLAUDE_SONNET_4_5_CONFIG: ModelConfig = createAnthropicModelConfig(
  'claude-sonnet-4-5-20250929',
)

export const CLAUDE_SONNET_4_6_CONFIG: ModelConfig =
  createAnthropicModelConfig('claude-sonnet-4-6')

export const CLAUDE_OPUS_4_CONFIG: ModelConfig = createAnthropicModelConfig(
  'claude-opus-4-20250514',
)

export const CLAUDE_OPUS_4_1_CONFIG: ModelConfig = createAnthropicModelConfig(
  'claude-opus-4-1-20250805',
)

export const CLAUDE_OPUS_4_5_CONFIG: ModelConfig = createAnthropicModelConfig(
  'claude-opus-4-5-20251101',
)

export const CLAUDE_OPUS_4_6_CONFIG: ModelConfig =
  createAnthropicModelConfig('claude-opus-4-6')

export const ALL_MODEL_CONFIGS = {
  haiku35: CLAUDE_3_5_HAIKU_CONFIG,
  haiku45: CLAUDE_HAIKU_4_5_CONFIG,
  sonnet35: CLAUDE_3_5_V2_SONNET_CONFIG,
  sonnet37: CLAUDE_3_7_SONNET_CONFIG,
  sonnet40: CLAUDE_SONNET_4_CONFIG,
  sonnet45: CLAUDE_SONNET_4_5_CONFIG,
  sonnet46: CLAUDE_SONNET_4_6_CONFIG,
  opus40: CLAUDE_OPUS_4_CONFIG,
  opus41: CLAUDE_OPUS_4_1_CONFIG,
  opus45: CLAUDE_OPUS_4_5_CONFIG,
  opus46: CLAUDE_OPUS_4_6_CONFIG,
} as const satisfies Record<string, ModelConfig>

export type ModelKey = keyof typeof ALL_MODEL_CONFIGS

export const CANONICAL_MODEL_IDS = Object.fromEntries(
  Object.entries(ALL_MODEL_CONFIGS).map(([key, cfg]) => [key, cfg.anthropic]),
) as Record<ModelKey, string>

export type CanonicalModelId = (typeof ALL_MODEL_CONFIGS)[ModelKey]['anthropic']

export const CANONICAL_ID_TO_KEY = Object.fromEntries(
  Object.entries(ALL_MODEL_CONFIGS).map(([key, cfg]) => [cfg.anthropic, key]),
) as Record<string, ModelKey>

export interface MultiVendorModelPreset {
  id: string
  provider: ApiProvider
  label: string
  description: string
  contextWindow: number
  maxOutputTokens: number
  supportsThinking: boolean
}

export const MULTI_VENDOR_MODEL_PRESETS: readonly MultiVendorModelPreset[] = [
  {
    id: 'claude-sonnet-4-6',
    provider: 'anthropic',
    label: 'Claude Sonnet 4.6',
    description: 'Balanced Anthropic coding and agentic model',
    contextWindow: 200_000,
    maxOutputTokens: 64_000,
    supportsThinking: true,
  },
  {
    id: 'claude-opus-4-6',
    provider: 'anthropic',
    label: 'Claude Opus 4.6',
    description: 'High-reasoning Anthropic model for complex architecture',
    contextWindow: 200_000,
    maxOutputTokens: 64_000,
    supportsThinking: true,
  },
  {
    id: 'claude-haiku-4-5-20251001',
    provider: 'anthropic',
    label: 'Claude Haiku 4.5',
    description: 'Fast, low-latency Anthropic model',
    contextWindow: 200_000,
    maxOutputTokens: 64_000,
    supportsThinking: true,
  },
  {
    id: 'gpt-4.1',
    provider: 'openai',
    label: 'GPT-4.1',
    description: 'Flagship OpenAI coding model with 1M context',
    contextWindow: 1_047_576,
    maxOutputTokens: 32_768,
    supportsThinking: false,
  },
  {
    id: 'gpt-4.1-mini',
    provider: 'openai',
    label: 'GPT-4.1 Mini',
    description: 'Fast, cost-efficient OpenAI coding model with 1M context',
    contextWindow: 1_047_576,
    maxOutputTokens: 32_768,
    supportsThinking: false,
  },
  {
    id: 'gpt-4.1-nano',
    provider: 'openai',
    label: 'GPT-4.1 Nano',
    description: 'Ultra-low-latency OpenAI model for lightweight tasks',
    contextWindow: 1_047_576,
    maxOutputTokens: 32_768,
    supportsThinking: false,
  },
  {
    id: 'gpt-4o',
    provider: 'openai',
    label: 'GPT-4o',
    description: 'Multimodal OpenAI model with 128K context',
    contextWindow: 128_000,
    maxOutputTokens: 16_384,
    supportsThinking: false,
  },
  {
    id: 'gpt-4o-mini',
    provider: 'openai',
    label: 'GPT-4o Mini',
    description: 'Lightweight multimodal OpenAI model',
    contextWindow: 128_000,
    maxOutputTokens: 16_384,
    supportsThinking: false,
  },
  {
    id: 'o3',
    provider: 'openai',
    label: 'o3',
    description: 'OpenAI frontier reasoning model with 200K context',
    contextWindow: 200_000,
    maxOutputTokens: 100_000,
    supportsThinking: true,
  },
  {
    id: 'o4-mini',
    provider: 'openai',
    label: 'o4-mini',
    description: 'Fast OpenAI reasoning model with 200K context',
    contextWindow: 200_000,
    maxOutputTokens: 100_000,
    supportsThinking: true,
  },
  {
    id: 'gemini-2.5-pro',
    provider: 'gemini',
    label: 'Gemini 2.5 Pro',
    description: 'Google Gemini reasoning & coding model with 1M context',
    contextWindow: 1_048_576,
    maxOutputTokens: 65_536,
    supportsThinking: true,
  },
  {
    id: 'gemini-2.5-flash',
    provider: 'gemini',
    label: 'Gemini 2.5 Flash',
    description: 'Fast Google Gemini multimodal model with 1M context',
    contextWindow: 1_048_576,
    maxOutputTokens: 65_536,
    supportsThinking: true,
  },
  {
    id: 'gemini-2.0-flash',
    provider: 'gemini',
    label: 'Gemini 2.0 Flash',
    description: 'Low-latency Google Gemini model with 1M context',
    contextWindow: 1_048_576,
    maxOutputTokens: 8_192,
    supportsThinking: false,
  },
  {
    id: 'openai/gpt-4.1',
    provider: 'openrouter',
    label: 'OpenRouter: GPT-4.1',
    description: 'OpenAI GPT-4.1 via OpenRouter',
    contextWindow: 1_047_576,
    maxOutputTokens: 32_768,
    supportsThinking: false,
  },
  {
    id: 'deepseek/deepseek-r1',
    provider: 'openrouter',
    label: 'OpenRouter: DeepSeek R1',
    description: 'DeepSeek R1 reasoning model via OpenRouter',
    contextWindow: 163_840,
    maxOutputTokens: 32_768,
    supportsThinking: true,
  },
  {
    id: 'anthropic/claude-sonnet-4',
    provider: 'openrouter',
    label: 'OpenRouter: Claude Sonnet 4',
    description: 'Claude Sonnet 4 via OpenRouter',
    contextWindow: 200_000,
    maxOutputTokens: 64_000,
    supportsThinking: true,
  },
  {
    id: 'qwen2.5-coder:7b',
    provider: 'ollama',
    label: 'Qwen 2.5 Coder 7B (Ollama)',
    description: 'Local Ollama coding model',
    contextWindow: 131_072,
    maxOutputTokens: 8_192,
    supportsThinking: false,
  },
]

export function getPresetsForProvider(
  provider: ApiProvider,
): MultiVendorModelPreset[] {
  return MULTI_VENDOR_MODEL_PRESETS.filter(p => p.provider === provider)
}
