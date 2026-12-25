import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import React from 'react'
import { PassThrough } from 'stream'
import {
  resetStateForTests,
  setCwdState,
  setOriginalCwd,
} from '../../src/bootstrap/state.js'
import {
  discoverProviderModelsCli,
  PROVIDER_DEFINITIONS,
  ProviderPicker,
  type ProviderSelection,
  providerCommand,
  setProviderFetchForTests,
} from '../../src/commands/provider/index.js'
import { ThemeProvider } from '../../src/components/design_system/theme_provider.js'
import {
  AVAILABLE_MODELS,
  ModelPicker,
} from '../../src/components/model_picker.js'
import { OverlayProvider } from '../../src/context/overlay_context.js'
import { render } from '../../src/ink/root.js'
import { KeybindingSetup } from '../../src/keybindings/keybinding_provider_setup.js'
import {
  type AppState,
  createAppStateStore,
} from '../../src/state/app_state_store.js'
import type { LocalJsxCommandContext } from '../../src/types/command.js'
import type { ToolUseContext } from '../../src/types/forward.js'
import { getClaudeConfigHomeDir } from '../../src/utilities/env_utils.js'
import { resetSettingsCache } from '../../src/utilities/settings/settings_cache.js'

const SAVED_ENV_KEYS = [
  'COPILOT_CONFIG_DIR',
  'COPILOT_CLI_PROVIDER',
  'COPILOT_CLI_API_BASE_URL',
  'COPILOT_CLI_API_KEY',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_BASE_URL',
  'OPENAI_API_KEY',
  'OPENAI_BASE_URL',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'GEMINI_BASE_URL',
  'OPENROUTER_API_KEY',
  'OPENROUTER_BASE_URL',
  'OLLAMA_HOST',
  'OLLAMA_BASE_URL',
  'OLLAMA_API_KEY',
  'LMSTUDIO_BASE_URL',
  'VLLM_BASE_URL',
  'LOCAL_LLM_BASE_URL',
] as const

function createTestStreams(columns = 104, rows = 36) {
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

function TestUiProviders({ children }: { children: React.ReactNode }) {
  return (
    <ThemeProvider initialTheme="dark">
      <OverlayProvider>
        <KeybindingSetup enableWatcher={false}>{children}</KeybindingSetup>
      </OverlayProvider>
    </ThemeProvider>
  )
}

async function waitFor(
  predicate: () => boolean,
  timeoutMs = 1500,
): Promise<void> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return
    await new Promise(resolve => setTimeout(resolve, 15))
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`)
}

function makeCommandContext(store = createAppStateStore()): {
  context: ToolUseContext & LocalJsxCommandContext
  store: ReturnType<typeof createAppStateStore>
} {
  const context = {
    abortController: new AbortController(),
    messages: [],
    readFileState: new Map(),
    setMessages: () => {},
    options: {
      ideInstallationStatus: null,
      theme: 'dark',
    },
    onChangeApiKey: () => {},
    getAppState: () => store.getState(),
    setAppState: (updater: (prev: AppState) => AppState) => {
      store.setState(updater)
    },
  } as unknown as ToolUseContext & LocalJsxCommandContext

  return { context, store }
}

describe('Phase 14 — Multi-Vendor <ModelPicker />, <ProviderPicker />, and /provider Slash Command', () => {
  let workDir: string
  let configDir: string
  let savedEnv: Record<string, string | undefined>
  const serversToStop: Array<{ stop: (closeActiveConnections?: boolean) => void }> = []

  beforeEach(() => {
    savedEnv = {}
    for (const key of SAVED_ENV_KEYS) {
      savedEnv[key] = process.env[key]
      delete process.env[key]
    }

    workDir = mkdtempSync(join(tmpdir(), 'copilot-p14-work-'))
    configDir = mkdtempSync(join(tmpdir(), 'copilot-p14-cfg-'))
    process.env.COPILOT_CONFIG_DIR = configDir
    getClaudeConfigHomeDir.cache.clear?.()

    resetStateForTests()
    resetSettingsCache()
    setProviderFetchForTests(undefined)
    setOriginalCwd(workDir)
    setCwdState(workDir)
  })

  afterEach(() => {
    while (serversToStop.length > 0) {
      const srv = serversToStop.pop()
      srv?.stop(true)
    }

    setProviderFetchForTests(undefined)
    resetSettingsCache()
    resetStateForTests()

    for (const key of SAVED_ENV_KEYS) {
      const val = savedEnv[key]
      if (val === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = val
      }
    }
    getClaudeConfigHomeDir.cache.clear?.()

    rmSync(workDir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 40,
    })
    rmSync(configDir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 40,
    })
  })

  test('AVAILABLE_MODELS preserves claude-sonnet-4-6 at index 0 and includes Anthropic, OpenAI, Google Gemini, and Local presets', () => {
    expect(AVAILABLE_MODELS[0]?.id).toBe('claude-sonnet-4-6')

    const ids = AVAILABLE_MODELS.map(m => m.id)
    // Anthropic
    expect(ids).toContain('claude-sonnet-4-6')
    expect(ids).toContain('claude-opus-4-6')
    expect(ids).toContain('claude-haiku-4-5')
    // OpenAI
    expect(ids).toContain('openai:gpt-4.1')
    expect(ids).toContain('openai:gpt-4.1-mini')
    expect(ids).toContain('openai:o3')
    expect(ids).toContain('openai:o4-mini')
    expect(ids).toContain('openai:gpt-4o')
    // Google Gemini
    expect(ids).toContain('gemini:gemini-2.5-pro')
    expect(ids).toContain('gemini:gemini-2.5-flash')
    expect(ids).toContain('gemini:gemini-2.0-flash')
    // Local
    expect(ids).toContain('ollama:qwen2.5-coder:7b')
    expect(ids).toContain('ollama:llama3.3')
    expect(ids).toContain('lmstudio:local-model')
    expect(ids).toContain('vllm:local-model')
  })

  test('<ModelPicker /> renders multi-vendor options, supports filterProvider and extraModels, and emits selection/cancel', async () => {
    const { stdout, stdin } = createTestStreams(104, 38)
    const selected: string[] = []
    let cancelled = false

    const inst = render(
      <TestUiProviders>
        <ModelPicker
          currentModel="openai:gpt-4.1"
          filterProvider="openai"
          extraModels={[
            {
              id: 'openai:ft-gpt-4.1-acme',
              label: '[OpenAI] Fine-Tuned Acme (openai:ft-gpt-4.1-acme)',
              description: 'Custom fine-tuned endpoint model',
            },
          ]}
          onSelect={id => selected.push(id)}
          onCancel={() => {
            cancelled = true
          }}
        />
      </TestUiProviders>,
      { stdout, stdin },
    )

    const screen = inst.ink.getPlainScreenLines().join('\n')
    expect(screen).toContain('Select Model (/model)')
    expect(screen).toContain('Vendors: Anthropic · OpenAI · Google Gemini · Local')
    expect(screen).toContain('openai:gpt-4.1')
    expect(screen).toContain('openai:o3')
    expect(screen).toContain('openai:ft-gpt-4.1-acme')
    expect(screen).not.toContain('claude-opus-4-6')

    // Move down once from openai:gpt-4.1 -> openai:gpt-4.1-mini and select
    stdin.write('\x1b[B\r')
    inst.flush()
    expect(selected).toEqual(['openai:gpt-4.1-mini'])

    // Verify local filter groups ollama, lmstudio, and vllm together
    inst.rerender(
      <TestUiProviders>
        <ModelPicker
          filterProvider="local"
          onSelect={id => selected.push(id)}
          onCancel={() => {
            cancelled = true
          }}
        />
      </TestUiProviders>,
    )
    inst.flush()
    const localScreen = inst.ink.getPlainScreenLines().join('\n')
    expect(localScreen).toContain('ollama:qwen2.5-coder:7b')
    expect(localScreen).toContain('lmstudio:local-model')
    expect(localScreen).toContain('vllm:local-model')
    expect(localScreen).not.toContain('openai:gpt-4.1')

    stdin.write('\r')
    inst.flush()
    expect(selected).toEqual(['openai:gpt-4.1-mini', 'ollama:qwen2.5-coder:7b'])

    stdin.write('\x1b')
    await waitFor(() => {
      inst.flush()
      return cancelled
    })
    expect(cancelled).toBe(true)

    inst.unmount()
  })

  test('<ProviderPicker /> renders all 8 providers with credential badges ([API Key Set] / [Missing Key] / [Local / Keyless]), endpoints, and selection', async () => {
    expect(PROVIDER_DEFINITIONS.map(p => p.id)).toEqual([
      'anthropic',
      'openai',
      'gemini',
      'openrouter',
      'ollama',
      'lmstudio',
      'vllm',
      'local',
    ])

    const { stdout, stdin } = createTestStreams(110, 36)
    const selections: ProviderSelection[] = []
    let cancelled = false

    const mockEnv: Record<string, string | undefined> = {
      OPENAI_API_KEY: 'sk-test-openai-key',
      OPENROUTER_API_KEY: 'sk-or-test-key',
    }

    const inst = render(
      <TestUiProviders>
        <ProviderPicker
          currentProvider="anthropic"
          env={mockEnv}
          onSelect={sel => selections.push(sel)}
          onCancel={() => {
            cancelled = true
          }}
        />
      </TestUiProviders>,
      { stdout, stdin },
    )

    const screen = inst.ink.getPlainScreenLines().join('\n')
    expect(screen).toContain('Select LLM Provider (/provider)')
    expect(screen).toContain('Anthropic (Claude) (anthropic) [Missing Key]')
    expect(screen).toContain('OpenAI (openai) [API Key Set]')
    expect(screen).toContain('Google Gemini (gemini) [Missing Key]')
    expect(screen).toContain('OpenRouter (openrouter) [API Key Set]')
    expect(screen).toContain('Ollama (Local) (ollama) [Local / Keyless]')
    expect(screen).toContain('LM Studio (Local) (lmstudio) [Local / Keyless]')
    expect(screen).toContain('vLLM (Local / Self-Hosted) (vllm) [Local / Keyless]')
    expect(screen).toContain('Local OpenAI-Compatible (local) [Local / Keyless]')
    expect(screen).toContain('https://api.openai.com/v1')
    expect(screen).toContain('http://localhost:11434/v1')

    // Move down from anthropic (0) -> openai (1) and press Enter
    stdin.write('\x1b[B\r')
    inst.flush()
    expect(selections).toEqual([
      {
        provider: 'openai',
        defaultModel: 'openai:gpt-4.1',
        baseUrl: 'https://api.openai.com/v1',
      },
    ])

    stdin.write('\x1b')
    await waitFor(() => {
      inst.flush()
      return cancelled
    })
    expect(cancelled).toBe(true)

    inst.unmount()
  })

  test('/provider list and /provider status report all providers, active provider, resolved endpoints, and credential status', async () => {
    expect(providerCommand.type).toBe('local-jsx')
    expect(providerCommand.name).toBe('provider')
    expect(providerCommand.aliases).toContain('providers')

    process.env.OPENAI_API_KEY = 'sk-live-123'
    process.env.GEMINI_API_KEY = 'AIza-test-456'

    const { context } = makeCommandContext()
    if (providerCommand.type !== 'local-jsx') {
      throw new Error('Expected local-jsx command')
    }
    const mod = await providerCommand.load()

    let listOutput = ''
    const jsxNode = await mod.call(
      msg => {
        listOutput = msg ?? ''
      },
      context,
      'list',
    )
    expect(jsxNode).toBeNull()
    expect(listOutput).toContain('Active provider: anthropic')
    expect(listOutput).toContain('anthropic [active]')
    expect(listOutput).toContain('[Missing Key] (set ANTHROPIC_API_KEY)')
    expect(listOutput).toContain('openai — OpenAI · [API Key Set] (OPENAI_API_KEY)')
    expect(listOutput).toContain('gemini — Google Gemini · [API Key Set] (GEMINI_API_KEY)')
    expect(listOutput).toContain('openrouter — OpenRouter · [Missing Key] (set OPENROUTER_API_KEY)')
    expect(listOutput).toContain('ollama — Ollama (Local) · [Local / Keyless]')
    expect(listOutput).toContain('lmstudio — LM Studio (Local) · [Local / Keyless]')
    expect(listOutput).toContain('vllm — vLLM (Local / Self-Hosted) · [Local / Keyless]')
    expect(listOutput).toContain('local — Local OpenAI-Compatible · [Local / Keyless]')
  })

  test('/provider openai https://api.example.com/v1 updates env, persists userSettings, switches model family, and preserves matching family', async () => {
    const { context, store } = makeCommandContext()
    if (providerCommand.type !== 'local-jsx') {
      throw new Error('Expected local-jsx command')
    }
    const mod = await providerCommand.load()

    let doneSummary = ''
    const node = await mod.call(
      msg => {
        doneSummary = msg ?? ''
      },
      context,
      'openai https://api.example.com/v1',
    )
    expect(node).toBeNull()
    expect(doneSummary).toContain('Switched active provider to openai')
    expect(doneSummary).toContain('https://api.example.com/v1')
    expect(doneSummary).toContain('openai:gpt-4.1')

    expect(process.env.COPILOT_CLI_PROVIDER).toBe('openai')
    expect(process.env.COPILOT_CLI_API_BASE_URL).toBe(
      'https://api.example.com/v1',
    )
    expect(store.getState().mainLoopModelForSession).toBe('openai:gpt-4.1')

    const settingsFile = join(configDir, 'settings.json')
    const persisted = JSON.parse(readFileSync(settingsFile, 'utf8')) as {
      provider?: string
      apiBaseUrl?: string
    }
    expect(persisted.provider).toBe('openai')
    expect(persisted.apiBaseUrl).toBe('https://api.example.com/v1')

    // If user manually selected openai:o3 (same family), switching OpenAI base URL preserves openai:o3
    store.setState(prev => ({
      ...prev,
      mainLoopModelForSession: 'openai:o3',
    }))
    await mod.call(
      msg => {
        doneSummary = msg ?? ''
      },
      context,
      'openai https://proxy.example.org/v1',
    )
    expect(store.getState().mainLoopModelForSession).toBe('openai:o3')
    expect(process.env.COPILOT_CLI_API_BASE_URL).toBe(
      'https://proxy.example.org/v1',
    )

    // Interactive /provider (no args) returns <ProviderPicker /> JSX and switches on selection
    const pickerElement = await mod.call(
      msg => {
        doneSummary = msg ?? ''
      },
      context,
      '',
    )
    expect(pickerElement).not.toBeNull()

    const { stdout, stdin } = createTestStreams(110, 36)
    const inst = render(<TestUiProviders>{pickerElement}</TestUiProviders>, {
      stdout,
      stdin,
    })
    // Focus starts on 'openai' (index 1); move down once to 'gemini' (index 2) and press Enter
    stdin.write('\x1b[B\r')
    inst.flush()
    inst.unmount()

    expect(process.env.COPILOT_CLI_PROVIDER).toBe('gemini')
    expect(store.getState().mainLoopModelForSession).toBe(
      'gemini:gemini-2.5-pro',
    )
  })

  test('/provider models ollama probes a local Bun.serve mock Ollama /api/tags server and discoverProviderModelsCli supports injectable fetchFn', async () => {
    const hitPaths: string[] = []
    const server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch(req) {
        const url = new URL(req.url)
        hitPaths.push(url.pathname)
        if (url.pathname === '/api/tags') {
          return Response.json({
            models: [
              {
                name: 'qwen2.5-coder:7b',
                model: 'qwen2.5-coder:7b',
                size: 4_700_000_000,
              },
              {
                name: 'llama3.3:70b',
                model: 'llama3.3:70b',
                size: 42_500_000_000,
              },
            ],
          })
        }
        return new Response('Not Found', { status: 404 })
      },
    })
    serversToStop.push(server)

    const mockOllamaOrigin = `http://127.0.0.1:${server.port}`
    process.env.OLLAMA_HOST = mockOllamaOrigin

    const { context } = makeCommandContext()
    if (providerCommand.type !== 'local-jsx') {
      throw new Error('Expected local-jsx command')
    }
    const mod = await providerCommand.load()

    let modelsOutput = ''
    const jsxNode = await mod.call(
      msg => {
        modelsOutput = msg ?? ''
      },
      context,
      'models ollama',
    )
    expect(jsxNode).toBeNull()
    expect(hitPaths).toContain('/api/tags')
    expect(modelsOutput).toContain('Discovered 2 model(s) from ollama')
    expect(modelsOutput).toContain('ollama:qwen2.5-coder:7b')
    expect(modelsOutput).toContain('ollama:llama3.3:70b')

    // Also test discoverProviderModelsCli with an injected fetchFn against OpenAI /v1/models payload
    const requestedUrls: string[] = []
    const requestedAuth: Array<string | null> = []
    const customFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const urlStr =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url
      requestedUrls.push(urlStr)
      const headers = new Headers(init?.headers)
      requestedAuth.push(headers.get('Authorization'))
      return Response.json({
        object: 'list',
        data: [
          { id: 'gpt-4.1', owned_by: 'openai' },
          { id: 'o4-mini', owned_by: 'openai' },
        ],
      })
    }) as unknown as typeof fetch

    const openaiDiscovery = await discoverProviderModelsCli('openai', {
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-injected-test',
      fetchFn: customFetch,
    })

    expect(requestedUrls).toEqual(['https://api.example.com/v1/models'])
    expect(requestedAuth).toEqual(['Bearer sk-injected-test'])
    expect(openaiDiscovery.error).toBeUndefined()
    expect(openaiDiscovery.models.map(m => m.qualifiedId)).toEqual([
      'openai:gpt-4.1',
      'openai:o4-mini',
    ])
  })
})
