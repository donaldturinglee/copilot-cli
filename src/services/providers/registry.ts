/**
 * Central Provider Descriptor Registry and singleton adapter resolver for all
 * multi-vendor and local LLM backends (`anthropic`, `openai`, `openrouter`,
 * `gemini`, `ollama`, `lmstudio`, `vllm`, `local`).
 */

import { AnthropicProviderAdapter } from './anthropic_adapter.js'
import { GeminiProviderAdapter } from './gemini_adapter.js'
import { LocalProviderAdapter } from './local_adapter.js'
import { OpenAiCompatibleProviderAdapter } from './openai_adapter.js'
import type {
  LlmProviderAdapter,
  NonAnthropicProviderId,
  ProviderDescriptor,
  VendorProviderId,
} from './types.js'

export const PROVIDER_DESCRIPTORS: Readonly<
  Record<VendorProviderId, ProviderDescriptor>
> = Object.freeze({
  anthropic: {
    id: 'anthropic',
    label: 'Anthropic API',
    family: 'anthropic-messages',
    defaultBaseUrl: 'https://api.anthropic.com',
    apiKeyEnvVars: ['ANTHROPIC_API_KEY'],
    baseUrlEnvVars: ['ANTHROPIC_BASE_URL'],
    defaultModel: 'claude-sonnet-4-6',
    smallFastModel: 'claude-haiku-4-5-20251001',
    requiresApiKey: true,
    isLocal: false,
  },
  openai: {
    id: 'openai',
    label: 'OpenAI',
    family: 'openai-chat',
    defaultBaseUrl: 'https://api.openai.com/v1',
    apiKeyEnvVars: ['OPENAI_API_KEY'],
    baseUrlEnvVars: ['OPENAI_BASE_URL'],
    defaultModel: 'gpt-4o',
    smallFastModel: 'gpt-4o-mini',
    requiresApiKey: true,
    isLocal: false,
  },
  openrouter: {
    id: 'openrouter',
    label: 'OpenRouter',
    family: 'openai-chat',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    apiKeyEnvVars: ['OPENROUTER_API_KEY'],
    baseUrlEnvVars: ['OPENROUTER_BASE_URL'],
    defaultModel: 'openai/gpt-4.1',
    smallFastModel: 'openai/gpt-4.1-mini',
    requiresApiKey: true,
    isLocal: false,
  },
  gemini: {
    id: 'gemini',
    label: 'Google Gemini',
    family: 'gemini-generate-content',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    apiKeyEnvVars: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
    baseUrlEnvVars: ['GEMINI_BASE_URL'],
    defaultModel: 'gemini-2.5-pro',
    smallFastModel: 'gemini-2.5-flash',
    requiresApiKey: true,
    isLocal: false,
  },
  ollama: {
    id: 'ollama',
    label: 'Ollama (Local)',
    family: 'openai-chat',
    defaultBaseUrl: 'http://localhost:11434/v1',
    apiKeyEnvVars: ['OLLAMA_API_KEY'],
    baseUrlEnvVars: ['OLLAMA_BASE_URL', 'OLLAMA_HOST'],
    defaultModel: 'qwen2.5-coder:latest',
    smallFastModel: 'qwen2.5-coder:7b',
    requiresApiKey: false,
    isLocal: true,
  },
  lmstudio: {
    id: 'lmstudio',
    label: 'LM Studio (Local)',
    family: 'openai-chat',
    defaultBaseUrl: 'http://localhost:1234/v1',
    apiKeyEnvVars: ['LMSTUDIO_API_KEY', 'LM_STUDIO_API_KEY'],
    baseUrlEnvVars: ['LMSTUDIO_BASE_URL', 'LM_STUDIO_BASE_URL'],
    defaultModel: 'local-model',
    smallFastModel: 'local-model',
    requiresApiKey: false,
    isLocal: true,
  },
  vllm: {
    id: 'vllm',
    label: 'vLLM (Self-Hosted)',
    family: 'openai-chat',
    defaultBaseUrl: 'http://localhost:8000/v1',
    apiKeyEnvVars: ['VLLM_API_KEY'],
    baseUrlEnvVars: ['VLLM_BASE_URL'],
    defaultModel: 'default',
    smallFastModel: 'default',
    requiresApiKey: false,
    isLocal: true,
  },
  local: {
    id: 'local',
    label: 'Local OpenAI-Compatible Server',
    family: 'openai-chat',
    defaultBaseUrl: 'http://localhost:8080/v1',
    apiKeyEnvVars: ['LOCAL_LLM_API_KEY', 'OPENAI_API_KEY'],
    baseUrlEnvVars: ['LOCAL_LLM_BASE_URL', 'OPENAI_BASE_URL'],
    defaultModel: 'local-model',
    smallFastModel: 'local-model',
    requiresApiKey: false,
    isLocal: true,
  },
})

const NON_ANTHROPIC_PROVIDER_SET = new Set<string>([
  'openai',
  'openrouter',
  'gemini',
  'ollama',
  'lmstudio',
  'vllm',
  'local',
])

const ANTHROPIC_ADAPTER_SINGLETON = new AnthropicProviderAdapter()

const ADAPTER_SINGLETONS: Readonly<
  Record<VendorProviderId, LlmProviderAdapter>
> = Object.freeze({
  anthropic: ANTHROPIC_ADAPTER_SINGLETON,
  openai: new OpenAiCompatibleProviderAdapter('openai'),
  openrouter: new OpenAiCompatibleProviderAdapter('openrouter'),
  gemini: new GeminiProviderAdapter(),
  ollama: new LocalProviderAdapter('ollama'),
  lmstudio: new LocalProviderAdapter('lmstudio'),
  vllm: new LocalProviderAdapter('vllm'),
  local: new LocalProviderAdapter('local'),
})

export function isNonAnthropicProvider(
  provider: string,
): provider is NonAnthropicProviderId {
  return NON_ANTHROPIC_PROVIDER_SET.has(provider)
}

export function isVendorProviderId(
  provider: string,
): provider is VendorProviderId {
  return Object.prototype.hasOwnProperty.call(PROVIDER_DESCRIPTORS, provider)
}

export function getProviderDescriptor(
  provider: VendorProviderId,
): ProviderDescriptor {
  return PROVIDER_DESCRIPTORS[provider]
}

export function getAnthropicProviderAdapter(): AnthropicProviderAdapter {
  return ANTHROPIC_ADAPTER_SINGLETON
}

export function getProviderAdapter(
  provider: VendorProviderId,
): LlmProviderAdapter {
  const adapter = ADAPTER_SINGLETONS[provider]
  if (!adapter) {
    throw new Error(`Unsupported provider adapter: ${provider}`)
  }
  return adapter
}

export function getNonAnthropicProviderAdapter(
  provider: NonAnthropicProviderId,
): LlmProviderAdapter {
  const adapter = ADAPTER_SINGLETONS[provider]
  if (!adapter) {
    throw new Error(`Unsupported non-Anthropic provider adapter: ${provider}`)
  }
  return adapter
}
