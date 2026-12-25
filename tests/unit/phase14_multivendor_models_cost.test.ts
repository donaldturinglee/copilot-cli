import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  hasUnknownModelCost,
  resetCostState,
  resetStateForTests,
} from '../../src/bootstrap/state.js'
import {
  getContextWindowForModel,
  getModelMaxOutputTokens,
} from '../../src/utilities/context.js'
import {
  isModelAlias,
  isMultiVendorAlias,
  MODEL_ALIASES,
  MODEL_FAMILY_ALIASES,
  MULTI_VENDOR_ALIASES,
} from '../../src/utilities/model/aliases.js'
import { MULTI_VENDOR_MODEL_PRESETS } from '../../src/utilities/model/configs.js'
import {
  getDefaultMainLoopModelSetting,
  getMarketingNameForModel,
  getSmallFastModel,
  getUserSpecifiedModelSetting,
  normalizeModelStringForApi,
  parseUserSpecifiedModel,
} from '../../src/utilities/model/model.js'
import {
  getApiBaseUrlOverride,
  getApiProvider,
  getProviderApiKey,
  getProviderBaseUrl,
  getProviderOverride,
  hasProviderCredentials,
  isAnthropicProvider,
  isFirstPartyAnthropicBaseUrl,
  isLocalProvider,
  normalizeProviderId,
  parseProviderModelSpec,
  resetProviderOverridesForTesting,
  resolveProviderForModel,
  setApiBaseUrlOverride,
  setProviderOverride,
} from '../../src/utilities/model/providers.js'
import {
  calculateUsdCost,
  getModelCosts,
  getModelPricingString,
  ZERO_LOCAL_COST,
} from '../../src/utilities/model_cost.js'
import { resetSettingsCache } from '../../src/utilities/settings/settings_cache.js'
import {
  modelSupportsAdaptiveThinking,
  modelSupportsThinking,
} from '../../src/utilities/thinking.js'

const ENV_KEYS = [
  'COPILOT_CONFIG_DIR',
  'COPILOT_CLI_PROVIDER',
  'COPILOT_CLI_API_BASE_URL',
  'COPILOT_CLI_API_KEY',
  'COPILOT_CLI_MODEL',
  'COPILOT_CLI_CONTEXT_WINDOW',
  'COPILOT_CLI_LOCAL_BASE_URL',
  'COPILOT_CLI_LOCAL_API_KEY',
  'COPILOT_CLI_LOCAL_MODEL',
  'COPILOT_CLI_USE_BEDROCK',
  'COPILOT_CLI_USE_VERTEX',
  'COPILOT_CLI_USE_FOUNDRY',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_MODEL',
  'OPENAI_API_KEY',
  'OPENAI_BASE_URL',
  'OPENAI_MODEL',
  'OPENAI_SMALL_FAST_MODEL',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'GEMINI_BASE_URL',
  'GEMINI_MODEL',
  'GEMINI_SMALL_FAST_MODEL',
  'OPENROUTER_API_KEY',
  'OPENROUTER_BASE_URL',
  'OPENROUTER_MODEL',
  'OLLAMA_HOST',
  'OLLAMA_BASE_URL',
  'OLLAMA_API_KEY',
  'OLLAMA_MODEL',
  'LMSTUDIO_BASE_URL',
  'LMSTUDIO_API_KEY',
  'VLLM_BASE_URL',
  'VLLM_API_KEY',
  'NODE_ENV',
] as const

let savedEnv: Record<string, string | undefined> = {}
let tempDir = ''

beforeEach(() => {
  savedEnv = {}
  for (const key of ENV_KEYS) {
    savedEnv[key] = process.env[key]
    delete process.env[key]
  }
  tempDir = mkdtempSync(join(tmpdir(), 'copilot-phase14-multivendor-'))
  process.env.COPILOT_CONFIG_DIR = tempDir
  process.env.NODE_ENV = 'test'
  resetProviderOverridesForTesting()
  resetStateForTests()
  resetCostState()
  resetSettingsCache()
})

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = savedEnv[key]
    }
  }
  resetProviderOverridesForTesting()
  resetStateForTests()
  resetCostState()
  resetSettingsCache()
  if (tempDir) {
    rmSync(tempDir, { recursive: true, force: true })
  }
})

describe('Phase 14 — Multi-Vendor Model Routing, Context Sizing, Thinking & Pricing', () => {
  test('normalizes provider IDs and classifies Anthropic vs local providers', () => {
    expect(normalizeProviderId('anthropic')).toBe('anthropic')
    expect(normalizeProviderId('claude')).toBe('anthropic')
    expect(normalizeProviderId('1P')).toBe('anthropic')
    expect(normalizeProviderId('firstParty')).toBe('anthropic')
    expect(normalizeProviderId('first-party')).toBe('anthropic')
    expect(normalizeProviderId('bedrock')).toBeNull()
    expect(normalizeProviderId('vertex')).toBeNull()
    expect(normalizeProviderId('foundry')).toBeNull()
    expect(normalizeProviderId('OPENAI')).toBe('openai')
    expect(normalizeProviderId('openrouter')).toBe('openrouter')
    expect(normalizeProviderId('gemini')).toBe('gemini')
    expect(normalizeProviderId('Google')).toBe('gemini')
    expect(normalizeProviderId('ollama')).toBe('ollama')
    expect(normalizeProviderId('lmstudio')).toBe('lmstudio')
    expect(normalizeProviderId('lm-studio')).toBe('lmstudio')
    expect(normalizeProviderId('vllm')).toBe('vllm')
    expect(normalizeProviderId('local')).toBe('local')
    expect(normalizeProviderId('llamacpp')).toBe('local')
    expect(normalizeProviderId('llama.cpp')).toBe('local')
    expect(normalizeProviderId('qwen2.5-coder')).toBeNull()
    expect(normalizeProviderId('')).toBeNull()
    expect(normalizeProviderId(undefined)).toBeNull()

    expect(isAnthropicProvider('anthropic')).toBe(true)
    expect(isAnthropicProvider('openai')).toBe(false)
    expect(isAnthropicProvider('ollama')).toBe(false)

    expect(isLocalProvider('ollama')).toBe(true)
    expect(isLocalProvider('lmstudio')).toBe(true)
    expect(isLocalProvider('vllm')).toBe(true)
    expect(isLocalProvider('local')).toBe(true)
    expect(isLocalProvider('openai')).toBe(false)
    expect(isLocalProvider('anthropic')).toBe(false)
  })

  test('resolves getApiProvider() via runtime overrides, env, settings, and auto-detection', () => {
    expect(getApiProvider()).toBe('anthropic')

    process.env.OPENAI_API_KEY = 'sk-openai-test'
    expect(getApiProvider()).toBe('openai')

    process.env.ANTHROPIC_API_KEY = 'sk-ant-test'
    expect(getApiProvider()).toBe('anthropic')
    delete process.env.ANTHROPIC_API_KEY
    delete process.env.OPENAI_API_KEY

    process.env.GOOGLE_API_KEY = 'goog-key'
    expect(getApiProvider()).toBe('gemini')
    delete process.env.GOOGLE_API_KEY

    process.env.OPENROUTER_API_KEY = 'sk-or-test'
    expect(getApiProvider()).toBe('openrouter')
    delete process.env.OPENROUTER_API_KEY

    process.env.OLLAMA_HOST = '127.0.0.1:11434'
    expect(getApiProvider()).toBe('ollama')
    delete process.env.OLLAMA_HOST

    process.env.LMSTUDIO_BASE_URL = 'http://localhost:1234/v1'
    expect(getApiProvider()).toBe('lmstudio')
    delete process.env.LMSTUDIO_BASE_URL

    process.env.VLLM_BASE_URL = 'http://localhost:8000/v1'
    expect(getApiProvider()).toBe('vllm')
    delete process.env.VLLM_BASE_URL

    process.env.COPILOT_CLI_LOCAL_BASE_URL = 'http://localhost:8080/v1'
    expect(getApiProvider()).toBe('local')
    delete process.env.COPILOT_CLI_LOCAL_BASE_URL

    // Settings provider beats auto-detection
    writeFileSync(
      join(tempDir, 'settings.json'),
      JSON.stringify({
        provider: 'gemini',
        providers: {
          gemini: {
            baseUrl: 'https://custom-gemini.example.com/v1beta',
            apiKey: 'settings-gemini-key',
          },
        },
      }),
      'utf-8',
    )
    resetSettingsCache()
    process.env.OPENAI_API_KEY = 'sk-openai-test'
    expect(getApiProvider()).toBe('gemini')
    expect(getProviderBaseUrl('gemini')).toBe(
      'https://custom-gemini.example.com/v1beta',
    )
    expect(getProviderApiKey('gemini')).toBe('settings-gemini-key')

    // COPILOT_CLI_PROVIDER beats settings.provider
    process.env.COPILOT_CLI_PROVIDER = 'openrouter'
    expect(getApiProvider()).toBe('openrouter')

    // Runtime override beats COPILOT_CLI_PROVIDER
    setProviderOverride('llama.cpp')
    expect(getProviderOverride()).toBe('local')
    expect(getApiProvider()).toBe('local')

    resetProviderOverridesForTesting()
    expect(getProviderOverride()).toBeUndefined()
  })

  test('parses provider:model specs without mangling Ollama tags or Bedrock :0 ARNs', () => {
    expect(parseProviderModelSpec('ollama:qwen2.5-coder:32b')).toEqual({
      explicitProvider: 'ollama',
      modelId: 'qwen2.5-coder:32b',
    })
    expect(parseProviderModelSpec('qwen2.5-coder:32b')).toEqual({
      explicitProvider: null,
      modelId: 'qwen2.5-coder:32b',
    })
    expect(
      parseProviderModelSpec('us.anthropic.claude-sonnet-4-5-20250929-v1:0'),
    ).toEqual({
      explicitProvider: null,
      modelId: 'us.anthropic.claude-sonnet-4-5-20250929-v1:0',
    })
    expect(parseProviderModelSpec('openai:gpt-4.1')).toEqual({
      explicitProvider: 'openai',
      modelId: 'gpt-4.1',
    })
    expect(parseProviderModelSpec('gemini:gemini-2.5-pro')).toEqual({
      explicitProvider: 'gemini',
      modelId: 'gemini-2.5-pro',
    })
    expect(parseProviderModelSpec('google:gemini-2.5-flash')).toEqual({
      explicitProvider: 'gemini',
      modelId: 'gemini-2.5-flash',
    })
    expect(
      parseProviderModelSpec('openrouter:anthropic/claude-sonnet-4'),
    ).toEqual({
      explicitProvider: 'openrouter',
      modelId: 'anthropic/claude-sonnet-4',
    })
    expect(parseProviderModelSpec('ollama:')).toEqual({
      explicitProvider: null,
      modelId: 'ollama:',
    })

    // normalizeModelStringForApi strips [1m]/[2m] and leading provider: prefix
    expect(normalizeModelStringForApi('openai:gpt-4.1')).toBe('gpt-4.1')
    expect(normalizeModelStringForApi('ollama:qwen2.5-coder:32b')).toBe(
      'qwen2.5-coder:32b',
    )
    expect(normalizeModelStringForApi('qwen2.5-coder:32b')).toBe(
      'qwen2.5-coder:32b',
    )
    expect(
      normalizeModelStringForApi(
        'us.anthropic.claude-sonnet-4-5-20250929-v1:0',
      ),
    ).toBe('us.anthropic.claude-sonnet-4-5-20250929-v1:0')
    expect(normalizeModelStringForApi('anthropic:claude-opus-4-6[1m]')).toBe(
      'claude-opus-4-6',
    )
  })

  test('resolves provider routing, protocol families, base URLs, and credentials', () => {
    expect(getProviderBaseUrl('openai')).toBe('https://api.openai.com/v1')
    expect(getProviderBaseUrl('openrouter')).toBe(
      'https://openrouter.ai/api/v1',
    )
    expect(getProviderBaseUrl('gemini')).toBe(
      'https://generativelanguage.googleapis.com/v1beta',
    )
    expect(getProviderBaseUrl('ollama')).toBe('http://127.0.0.1:11434/v1')
    expect(getProviderBaseUrl('lmstudio')).toBe('http://127.0.0.1:1234/v1')
    expect(getProviderBaseUrl('vllm')).toBe('http://127.0.0.1:8000/v1')
    expect(getProviderBaseUrl('local')).toBe('http://127.0.0.1:8080/v1')
    expect(getProviderBaseUrl('anthropic')).toBe('https://api.anthropic.com')
    expect(isFirstPartyAnthropicBaseUrl()).toBe(false)

    // Normalizes OLLAMA_HOST without scheme or /v1
    process.env.OLLAMA_HOST = 'localhost:11434'
    expect(getProviderBaseUrl('ollama')).toBe('http://localhost:11434/v1')
    process.env.OLLAMA_BASE_URL = 'http://192.168.1.50:11434/'
    expect(getProviderBaseUrl('ollama')).toBe('http://192.168.1.50:11434/v1')
    delete process.env.OLLAMA_HOST
    delete process.env.OLLAMA_BASE_URL

    // Base URL runtime override takes highest priority
    setApiBaseUrlOverride('http://127.0.0.1:9999/v1/')
    expect(getApiBaseUrlOverride()).toBe('http://127.0.0.1:9999/v1/')
    expect(getProviderBaseUrl('openai')).toBe('http://127.0.0.1:9999/v1')
    setApiBaseUrlOverride(undefined)

    // Credentials check: local always true, cloud checks keys
    expect(hasProviderCredentials('ollama')).toBe(true)
    expect(hasProviderCredentials('lmstudio')).toBe(true)
    expect(hasProviderCredentials('vllm')).toBe(true)
    expect(hasProviderCredentials('local')).toBe(true)
    expect(hasProviderCredentials('openai')).toBe(false)

    process.env.OPENAI_API_KEY = 'sk-openai-123'
    process.env.GEMINI_API_KEY = 'gem-key-456'
    expect(hasProviderCredentials('openai')).toBe(true)
    expect(hasProviderCredentials('gemini')).toBe(true)

    // Prefix inference even when active provider is firstParty
    process.env.ANTHROPIC_API_KEY = 'sk-ant-789'
    expect(resolveProviderForModel('gpt-4.1')).toEqual({
      provider: 'openai',
      modelId: 'gpt-4.1',
      isAnthropicFamily: false,
      isLocal: false,
      protocolFamily: 'openai-chat',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-openai-123',
      requiresApiKey: true,
    })

    expect(resolveProviderForModel('o3')).toMatchObject({
      provider: 'openai',
      modelId: 'o3',
      protocolFamily: 'openai-chat',
      requiresApiKey: true,
    })

    expect(resolveProviderForModel('gemini-2.5-pro')).toEqual({
      provider: 'gemini',
      modelId: 'gemini-2.5-pro',
      isAnthropicFamily: false,
      isLocal: false,
      protocolFamily: 'gemini-generate-content',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      apiKey: 'gem-key-456',
      requiresApiKey: true,
    })

    expect(resolveProviderForModel('ollama:qwen2.5-coder:32b')).toEqual({
      provider: 'ollama',
      modelId: 'qwen2.5-coder:32b',
      isAnthropicFamily: false,
      isLocal: true,
      protocolFamily: 'openai-chat',
      baseUrl: 'http://127.0.0.1:11434/v1',
      apiKey: undefined,
      requiresApiKey: false,
    })

    // When active provider is openrouter, gpt-* and gemini-* stay on openrouter
    setProviderOverride('openrouter')
    process.env.OPENROUTER_API_KEY = 'sk-or-999'
    expect(resolveProviderForModel('gpt-4.1')).toMatchObject({
      provider: 'openrouter',
      modelId: 'gpt-4.1',
      protocolFamily: 'openai-chat',
      baseUrl: 'https://openrouter.ai/api/v1',
      apiKey: 'sk-or-999',
    })
    expect(resolveProviderForModel('gemini-2.5-flash')).toMatchObject({
      provider: 'openrouter',
      modelId: 'gemini-2.5-flash',
      protocolFamily: 'openai-chat',
    })
    // OpenRouter keeps claude-* on OpenRouter without hijacking back to Anthropic
    expect(resolveProviderForModel('claude-sonnet-4-6')).toMatchObject({
      provider: 'openrouter',
      modelId: 'claude-sonnet-4-6',
      isAnthropicFamily: false,
      protocolFamily: 'openai-chat',
    })

    // On OpenAI provider, explicit claude-* routes to anthropic peer provider
    setProviderOverride('openai')
    expect(resolveProviderForModel('claude-sonnet-4-6')).toMatchObject({
      provider: 'anthropic',
      modelId: 'claude-sonnet-4-6',
      isAnthropicFamily: true,
      protocolFamily: 'anthropic-messages',
    })
  })

  test('selects provider-aware defaults, small/fast models, aliases, presets, and marketing names', () => {
    expect(MODEL_ALIASES).toEqual([
      'sonnet',
      'opus',
      'haiku',
      'best',
      'sonnet[1m]',
      'opus[1m]',
      'opusplan',
    ])
    expect(MODEL_FAMILY_ALIASES).toEqual(['sonnet', 'opus', 'haiku'])
    expect(isModelAlias('sonnet')).toBe(true)
    expect(MULTI_VENDOR_ALIASES).toContain('gpt4')
    expect(MULTI_VENDOR_ALIASES).toContain('gemini-flash')
    expect(MULTI_VENDOR_ALIASES).toContain('ollama')
    expect(isMultiVendorAlias('GPT4O')).toBe(true)
    expect(MULTI_VENDOR_MODEL_PRESETS.length).toBeGreaterThanOrEqual(16)

    setProviderOverride('openai')
    expect(getDefaultMainLoopModelSetting()).toBe('gpt-4.1')
    expect(getSmallFastModel()).toBe('gpt-4.1-mini')

    setProviderOverride('gemini')
    expect(getDefaultMainLoopModelSetting()).toBe('gemini-2.5-pro')
    expect(getSmallFastModel()).toBe('gemini-2.5-flash')

    setProviderOverride('openrouter')
    expect(getDefaultMainLoopModelSetting()).toBe('openai/gpt-4.1')
    expect(getSmallFastModel()).toBe('openai/gpt-4.1-mini')

    setProviderOverride('ollama')
    expect(getDefaultMainLoopModelSetting()).toBe('ollama:qwen2.5-coder:7b')
    expect(getSmallFastModel()).toBe('ollama:qwen2.5-coder:7b')

    setProviderOverride('vllm')
    expect(getDefaultMainLoopModelSetting()).toBe('vllm:default')
    expect(getSmallFastModel()).toBe('vllm:default')

    resetProviderOverridesForTesting()
    process.env.COPILOT_CLI_MODEL = 'gemini:gemini-2.5-pro'
    expect(getUserSpecifiedModelSetting()).toBe('gemini:gemini-2.5-pro')

    expect(parseUserSpecifiedModel('gpt4')).toBe('gpt-4.1')
    expect(parseUserSpecifiedModel('gemini-flash')).toBe('gemini-2.5-flash')

    expect(getMarketingNameForModel('gpt-4.1')).toBe('GPT-4.1')
    expect(getMarketingNameForModel('gpt-4.1-mini')).toBe('GPT-4.1 Mini')
    expect(getMarketingNameForModel('gpt-4o')).toBe('GPT-4o')
    expect(getMarketingNameForModel('o3')).toBe('OpenAI o3')
    expect(getMarketingNameForModel('o4-mini')).toBe('OpenAI o4-mini')
    expect(getMarketingNameForModel('gemini-2.5-pro')).toBe('Gemini 2.5 Pro')
    expect(getMarketingNameForModel('gemini-2.5-flash')).toBe(
      'Gemini 2.5 Flash',
    )
    expect(getMarketingNameForModel('gemini-2.0-flash')).toBe(
      'Gemini 2.0 Flash',
    )
    expect(getMarketingNameForModel('ollama:qwen2.5-coder:7b')).toBe(
      'Ollama (qwen2.5-coder:7b)',
    )
  })

  test('computes multi-vendor context windows, output token limits, and thinking support', () => {
    expect(getContextWindowForModel('gemini-2.5-pro')).toBe(1_048_576)
    expect(getContextWindowForModel('gemini-2.0-flash')).toBe(1_048_576)
    expect(getContextWindowForModel('gemini-1.5-pro')).toBe(1_048_576)
    expect(getContextWindowForModel('gpt-4.1')).toBe(1_047_576)
    expect(getContextWindowForModel('gpt-4.1-mini')).toBe(1_047_576)
    expect(getContextWindowForModel('o3')).toBe(200_000)
    expect(getContextWindowForModel('o4-mini')).toBe(200_000)
    expect(getContextWindowForModel('gpt-4o')).toBe(128_000)
    expect(getContextWindowForModel('ollama:qwen2.5-coder:7b')).toBe(128_000)

    process.env.COPILOT_CLI_CONTEXT_WINDOW = '65536'
    expect(getContextWindowForModel('ollama:qwen2.5-coder:7b')).toBe(65_536)
    delete process.env.COPILOT_CLI_CONTEXT_WINDOW

    expect(getModelMaxOutputTokens('gemini-2.5-pro')).toEqual({
      default: 65_536,
      upperLimit: 65_536,
    })
    expect(getModelMaxOutputTokens('o3')).toEqual({
      default: 100_000,
      upperLimit: 100_000,
    })
    expect(getModelMaxOutputTokens('o4-mini')).toEqual({
      default: 100_000,
      upperLimit: 100_000,
    })
    expect(getModelMaxOutputTokens('gpt-4.1')).toEqual({
      default: 32_768,
      upperLimit: 32_768,
    })
    expect(getModelMaxOutputTokens('gpt-4o')).toEqual({
      default: 16_384,
      upperLimit: 16_384,
    })
    expect(getModelMaxOutputTokens('ollama:qwen2.5-coder:7b')).toEqual({
      default: 16_384,
      upperLimit: 32_768,
    })

    // Thinking capabilities across vendors
    expect(modelSupportsThinking('o1')).toBe(true)
    expect(modelSupportsThinking('o3')).toBe(true)
    expect(modelSupportsThinking('o4-mini')).toBe(true)
    expect(modelSupportsThinking('gpt-5')).toBe(true)
    expect(modelSupportsThinking('gpt-4.1')).toBe(false)
    expect(modelSupportsThinking('gpt-4o')).toBe(false)
    expect(modelSupportsThinking('gemini-2.5-pro')).toBe(true)
    expect(modelSupportsThinking('gemini-2.5-flash')).toBe(true)
    expect(modelSupportsThinking('gemini-3-pro')).toBe(true)
    expect(modelSupportsThinking('gemini-2.0-flash')).toBe(false)
    expect(modelSupportsThinking('openrouter:deepseek/deepseek-r1')).toBe(true)
    expect(modelSupportsThinking('ollama:qwq:32b')).toBe(true)
    expect(modelSupportsThinking('ollama:qwen3-thinking')).toBe(true)
    expect(modelSupportsThinking('ollama:qwen2.5-coder:7b')).toBe(false)
    expect(modelSupportsAdaptiveThinking('o3')).toBe(false)
    expect(modelSupportsAdaptiveThinking('claude-opus-4-6')).toBe(true)
  })

  test('computes $0 local costs without unknown-model tracking and exact OpenAI/Gemini USD costs', () => {
    resetCostState()
    expect(
      getModelCosts('ollama:qwen2.5-coder:32b', {
        input_tokens: 500_000,
        output_tokens: 100_000,
      }),
    ).toEqual(ZERO_LOCAL_COST)
    expect(
      calculateUsdCost('ollama:qwen2.5-coder:32b', {
        input_tokens: 500_000,
        output_tokens: 100_000,
      }),
    ).toBe(0)
    expect(
      calculateUsdCost('lmstudio:custom-gguf', {
        input_tokens: 1_000_000,
        output_tokens: 1_000_000,
      }),
    ).toBe(0)
    expect(
      calculateUsdCost('vllm:meta-llama/Llama-3.3-70B', {
        input_tokens: 1_000_000,
        output_tokens: 1_000_000,
      }),
    ).toBe(0)
    // Local bare model when active provider is ollama also incurs $0 and no unknown-cost tracking
    setProviderOverride('ollama')
    expect(
      calculateUsdCost('qwen2.5-coder:32b', {
        input_tokens: 250_000,
        output_tokens: 50_000,
      }),
    ).toBe(0)
    expect(hasUnknownModelCost()).toBe(false)
    expect(getModelPricingString('ollama:qwen2.5-coder:32b')).toBe(
      '$0/$0 per Mtok',
    )
    resetProviderOverridesForTesting()

    // OpenAI GPT-4.1: $2/M input, $8/M output, $0.5/M cache read
    expect(
      calculateUsdCost('openai:gpt-4.1', {
        input_tokens: 1_000_000,
        output_tokens: 1_000_000,
        cache_read_input_tokens: 1_000_000,
      }),
    ).toBeCloseTo(2 + 8 + 0.5, 6)

    // GPT-4.1-mini: $0.4/$1.6, cache read $0.1
    expect(
      calculateUsdCost('gpt-4.1-mini-2025-04-14', {
        input_tokens: 1_000_000,
        output_tokens: 1_000_000,
        cache_read_input_tokens: 1_000_000,
      }),
    ).toBeCloseTo(0.4 + 1.6 + 0.1, 6)

    // GPT-4.1-nano: $0.1/$0.4
    expect(
      calculateUsdCost('gpt-4.1-nano', {
        input_tokens: 1_000_000,
        output_tokens: 1_000_000,
      }),
    ).toBeCloseTo(0.1 + 0.4, 6)

    // GPT-4o: $2.5/$10, cache read $1.25
    expect(
      calculateUsdCost('gpt-4o', {
        input_tokens: 1_000_000,
        output_tokens: 1_000_000,
        cache_read_input_tokens: 1_000_000,
      }),
    ).toBeCloseTo(2.5 + 10 + 1.25, 6)

    // GPT-4o-mini: $0.15/$0.6
    expect(
      calculateUsdCost('gpt-4o-mini', {
        input_tokens: 1_000_000,
        output_tokens: 1_000_000,
      }),
    ).toBeCloseTo(0.15 + 0.6, 6)

    // o3: $2/$8, cache read $0.5
    expect(
      calculateUsdCost('o3', {
        input_tokens: 1_000_000,
        output_tokens: 1_000_000,
        cache_read_input_tokens: 1_000_000,
      }),
    ).toBeCloseTo(2 + 8 + 0.5, 6)

    // o3-mini: $1.1/$4.4
    expect(
      calculateUsdCost('o3-mini', {
        input_tokens: 1_000_000,
        output_tokens: 1_000_000,
      }),
    ).toBeCloseTo(1.1 + 4.4, 6)

    // o4-mini: $1.1/$4.4, cache read $0.275
    expect(
      calculateUsdCost('o4-mini', {
        input_tokens: 1_000_000,
        output_tokens: 1_000_000,
        cache_read_input_tokens: 1_000_000,
      }),
    ).toBeCloseTo(1.1 + 4.4 + 0.275, 6)

    // Gemini 2.5 Pro: $1.25/$10, cache read $0.31
    expect(
      calculateUsdCost('gemini:gemini-2.5-pro', {
        input_tokens: 1_000_000,
        output_tokens: 1_000_000,
        cache_read_input_tokens: 1_000_000,
      }),
    ).toBeCloseTo(1.25 + 10 + 0.31, 6)

    // Gemini 2.5 Flash: $0.3/$2.5, cache read $0.075
    expect(
      calculateUsdCost('gemini-2.5-flash', {
        input_tokens: 1_000_000,
        output_tokens: 1_000_000,
        cache_read_input_tokens: 1_000_000,
      }),
    ).toBeCloseTo(0.3 + 2.5 + 0.075, 6)

    // Gemini 2.0 Flash: $0.1/$0.4, cache read $0.025
    expect(
      calculateUsdCost('gemini-2.0-flash', {
        input_tokens: 1_000_000,
        output_tokens: 1_000_000,
        cache_read_input_tokens: 1_000_000,
      }),
    ).toBeCloseTo(0.1 + 0.4 + 0.025, 6)

    expect(hasUnknownModelCost()).toBe(false)
  })
})
