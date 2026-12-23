/**
 * Canonical model identifier mappings across Anthropic 1P, Bedrock, Vertex,
 * Foundry, plus multi-vendor model presets for OpenAI, Gemini, OpenRouter,
 * and local inference servers.
 */

import type { ApiProvider } from './providers.js'

export interface ModelConfig {
  firstParty: string
  bedrock: string
  vertex: string
  foundry: string
  openai: string
  openrouter: string
  gemini: string
  ollama: string
  lmstudio: string
  vllm: string
  local: string
}

function createClaudeModelConfig(base: {
  firstParty: string
  bedrock: string
  vertex: string
  foundry: string
}): ModelConfig {
  return {
    ...base,
    openai: base.firstParty,
    openrouter: base.firstParty,
    gemini: base.firstParty,
    ollama: base.firstParty,
    lmstudio: base.firstParty,
    vllm: base.firstParty,
    local: base.firstParty,
  }
}

export const CLAUDE_3_5_HAIKU_CONFIG: ModelConfig = createClaudeModelConfig({
  firstParty: 'claude-3-5-haiku-20241022',
  bedrock: 'us.anthropic.claude-3-5-haiku-20241022-v1:0',
  vertex: 'claude-3-5-haiku@20241022',
  foundry: 'claude-3-5-haiku',
})

export const CLAUDE_HAIKU_4_5_CONFIG: ModelConfig = createClaudeModelConfig({
  firstParty: 'claude-haiku-4-5-20251001',
  bedrock: 'us.anthropic.claude-haiku-4-5-20251001-v1:0',
  vertex: 'claude-haiku-4-5@20251001',
  foundry: 'claude-haiku-4-5',
})

export const CLAUDE_3_5_V2_SONNET_CONFIG: ModelConfig = createClaudeModelConfig(
  {
    firstParty: 'claude-3-5-sonnet-20241022',
    bedrock: 'anthropic.claude-3-5-sonnet-20241022-v2:0',
    vertex: 'claude-3-5-sonnet-v2@20241022',
    foundry: 'claude-3-5-sonnet',
  },
)

export const CLAUDE_3_7_SONNET_CONFIG: ModelConfig = createClaudeModelConfig({
  firstParty: 'claude-3-7-sonnet-20250219',
  bedrock: 'us.anthropic.claude-3-7-sonnet-20250219-v1:0',
  vertex: 'claude-3-7-sonnet@20250219',
  foundry: 'claude-3-7-sonnet',
})

export const CLAUDE_SONNET_4_CONFIG: ModelConfig = createClaudeModelConfig({
  firstParty: 'claude-sonnet-4-20250514',
  bedrock: 'us.anthropic.claude-sonnet-4-20250514-v1:0',
  vertex: 'claude-sonnet-4@20250514',
  foundry: 'claude-sonnet-4',
})

export const CLAUDE_SONNET_4_5_CONFIG: ModelConfig = createClaudeModelConfig({
  firstParty: 'claude-sonnet-4-5-20250929',
  bedrock: 'us.anthropic.claude-sonnet-4-5-20250929-v1:0',
  vertex: 'claude-sonnet-4-5@20250929',
  foundry: 'claude-sonnet-4-5',
})

export const CLAUDE_SONNET_4_6_CONFIG: ModelConfig = createClaudeModelConfig({
  firstParty: 'claude-sonnet-4-6',
  bedrock: 'us.anthropic.claude-sonnet-4-6',
  vertex: 'claude-sonnet-4-6',
  foundry: 'claude-sonnet-4-6',
})

export const CLAUDE_OPUS_4_CONFIG: ModelConfig = createClaudeModelConfig({
  firstParty: 'claude-opus-4-20250514',
  bedrock: 'us.anthropic.claude-opus-4-20250514-v1:0',
  vertex: 'claude-opus-4@20250514',
  foundry: 'claude-opus-4',
})

export const CLAUDE_OPUS_4_1_CONFIG: ModelConfig = createClaudeModelConfig({
  firstParty: 'claude-opus-4-1-20250805',
  bedrock: 'us.anthropic.claude-opus-4-1-20250805-v1:0',
  vertex: 'claude-opus-4-1@20250805',
  foundry: 'claude-opus-4-1',
})

export const CLAUDE_OPUS_4_5_CONFIG: ModelConfig = createClaudeModelConfig({
  firstParty: 'claude-opus-4-5-20251101',
  bedrock: 'us.anthropic.claude-opus-4-5-20251101-v1:0',
  vertex: 'claude-opus-4-5@20251101',
  foundry: 'claude-opus-4-5',
})

export const CLAUDE_OPUS_4_6_CONFIG: ModelConfig = createClaudeModelConfig({
  firstParty: 'claude-opus-4-6',
  bedrock: 'us.anthropic.claude-opus-4-6-v1',
  vertex: 'claude-opus-4-6',
  foundry: 'claude-opus-4-6',
})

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
  Object.entries(ALL_MODEL_CONFIGS).map(([key, cfg]) => [key, cfg.firstParty]),
) as Record<ModelKey, string>

export type CanonicalModelId = (typeof ALL_MODEL_CONFIGS)[ModelKey]['firstParty']

export const CANONICAL_ID_TO_KEY = Object.fromEntries(
  Object.entries(ALL_MODEL_CONFIGS).map(([key, cfg]) => [cfg.firstParty, key]),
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
    description: 'Multimodal OpenAI model for general coding and reasoning',
    contextWindow: 128_000,
    maxOutputTokens: 16_384,
    supportsThinking: false,
  },
  {
    id: 'gpt-4o-mini',
    provider: 'openai',
    label: 'GPT-4o Mini',
    description: 'Compact multimodal OpenAI model',
    contextWindow: 128_000,
    maxOutputTokens: 16_384,
    supportsThinking: false,
  },
  {
    id: 'o3',
    provider: 'openai',
    label: 'OpenAI o3',
    description: 'Frontier OpenAI reasoning model for complex engineering',
    contextWindow: 200_000,
    maxOutputTokens: 100_000,
    supportsThinking: true,
  },
  {
    id: 'o4-mini',
    provider: 'openai',
    label: 'OpenAI o4-mini',
    description: 'Fast OpenAI reasoning model for coding and analysis',
    contextWindow: 200_000,
    maxOutputTokens: 100_000,
    supportsThinking: true,
  },
  {
    id: 'gemini-2.5-pro',
    provider: 'gemini',
    label: 'Gemini 2.5 Pro',
    description: 'Frontier Google Gemini reasoning model with 1M context',
    contextWindow: 1_048_576,
    maxOutputTokens: 65_536,
    supportsThinking: true,
  },
  {
    id: 'gemini-2.5-flash',
    provider: 'gemini',
    label: 'Gemini 2.5 Flash',
    description: 'Fast Google Gemini hybrid thinking model with 1M context',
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
    id: 'openrouter:anthropic/claude-sonnet-4',
    provider: 'openrouter',
    label: 'OpenRouter (Claude Sonnet 4)',
    description: 'Claude Sonnet 4 routed via OpenRouter',
    contextWindow: 200_000,
    maxOutputTokens: 64_000,
    supportsThinking: true,
  },
  {
    id: 'openrouter:deepseek/deepseek-r1',
    provider: 'openrouter',
    label: 'OpenRouter (DeepSeek R1)',
    description: 'DeepSeek R1 reasoning model routed via OpenRouter',
    contextWindow: 128_000,
    maxOutputTokens: 32_768,
    supportsThinking: true,
  },
  {
    id: 'ollama:qwen2.5-coder:7b',
    provider: 'ollama',
    label: 'Ollama (qwen2.5-coder:7b)',
    description: 'Local Qwen 2.5 Coder 7B running on Ollama',
    contextWindow: 128_000,
    maxOutputTokens: 16_384,
    supportsThinking: false,
  },
  {
    id: 'ollama:llama3.3',
    provider: 'ollama',
    label: 'Ollama (llama3.3)',
    description: 'Local Llama 3.3 running on Ollama',
    contextWindow: 128_000,
    maxOutputTokens: 16_384,
    supportsThinking: false,
  },
  {
    id: 'lmstudio:local-model',
    provider: 'lmstudio',
    label: 'LM Studio (local-model)',
    description: 'Currently loaded local model in LM Studio',
    contextWindow: 128_000,
    maxOutputTokens: 16_384,
    supportsThinking: false,
  },
  {
    id: 'vllm:local-model',
    provider: 'vllm',
    label: 'vLLM (local-model)',
    description: 'Self-hosted model served via vLLM',
    contextWindow: 128_000,
    maxOutputTokens: 16_384,
    supportsThinking: false,
  },
] as const
