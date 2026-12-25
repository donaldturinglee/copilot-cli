import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  resetCostState,
  resetStateForTests,
  setCwdState,
  setOriginalCwd,
} from '../../src/bootstrap/state.js'
import { scaffoldGithubActionWorkflow } from '../../src/commands/install_github_app/index.js'
import { findRelevantMemories } from '../../src/memdir/find_relevant_memories.js'
import {
  clearClaudeAiMcpConfigsCache,
  fetchClaudeAiMcpConfigs,
} from '../../src/services/mcp/claudeai.js'
import { fetchPolicyLimits } from '../../src/services/policy_limits/index.js'
import { fetchRemoteManagedSettings } from '../../src/services/remote_managed_settings/index.js'
import { countMessagesTokensWithApi } from '../../src/services/token_estimation.js'
import { connectVoiceStream } from '../../src/services/voice_stream_stt.js'
import type { ToolUseContext } from '../../src/tool.js'
import { WebSearchTool } from '../../src/tools/web_search_tool/web_search_tool.js'
import { getEmptyToolPermissionContext } from '../../src/types/permissions.js'
import {
  preconnectActiveProviderApi,
  resetApiPreconnectForTesting,
} from '../../src/utilities/api_preconnect.js'
import { getAttributionTexts } from '../../src/utilities/attribution.js'
import { getUserAgent, getWebFetchUserAgent } from '../../src/utilities/http.js'
import { execPromptHook } from '../../src/utilities/hooks/exec_prompt_hook.js'
import { isProviderManagedEnvVar } from '../../src/utilities/managed_env_constants.js'
import { readExternalClientMcpServers } from '../../src/utilities/mcp_client_import.js'
import {
  resetProviderOverridesForTesting,
  setProviderOverride,
} from '../../src/utilities/model/providers.js'
import { classifyBashCommand } from '../../src/utilities/permissions/bash_classifier.js'
import { resetSettingsCache } from '../../src/utilities/settings/settings_cache.js'

const SAVED_ENV_KEYS = [
  'COPILOT_CONFIG_DIR',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'OPENAI_API_KEY',
  'OPENAI_BASE_URL',
  'OPENAI_MODEL',
  'OPENAI_SMALL_FAST_MODEL',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'GEMINI_BASE_URL',
  'OLLAMA_HOST',
  'OLLAMA_BASE_URL',
  'OLLAMA_MODEL',
  'COPILOT_CLI_PROVIDER',
  'COPILOT_CLI_API_BASE_URL',
  'COPILOT_CLI_MODEL',
  'COPILOT_CLI_DDG_SEARCH_URL',
  'COPILOT_CLI_STT_BASE_URL',
  'TAVILY_API_KEY',
  'BRAVE_SEARCH_API_KEY',
] as const

describe('Phase 15 Integration — Zero-Anthropic-Egress Multi-Vendor Auxiliary Loop, Search, Token Counting, STT & Ecosystem', () => {
  let workDir: string
  let savedEnv: Record<string, string | undefined> = {}
  const activeServers: Array<{ stop: (close?: boolean) => void }> = []

  beforeEach(() => {
    savedEnv = {}
    for (const k of SAVED_ENV_KEYS) {
      savedEnv[k] = process.env[k]
      delete process.env[k]
    }
    resetStateForTests()
    resetCostState()
    resetSettingsCache()
    resetProviderOverridesForTesting()
    resetApiPreconnectForTesting()
    clearClaudeAiMcpConfigsCache()

    workDir = mkdtempSync(join(tmpdir(), 'copilot-p15-e2e-'))
    process.env.COPILOT_CONFIG_DIR = join(workDir, '.copilot-cfg')
    setOriginalCwd(workDir)
    setCwdState(workDir)
  })

  afterEach(() => {
    for (const srv of activeServers.splice(0)) {
      srv.stop(true)
    }
    for (const k of SAVED_ENV_KEYS) {
      if (savedEnv[k] === undefined) {
        delete process.env[k]
      } else {
        process.env[k] = savedEnv[k]
      }
    }
    clearClaudeAiMcpConfigsCache()
    resetApiPreconnectForTesting()
    resetProviderOverridesForTesting()
    resetCostState()
    resetSettingsCache()
    resetStateForTests()
    rmSync(workDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  })

  test('Keyless Local Ollama executes Bash classifier, Prompt Hook, Memory Recall, and WebSearch with zero Anthropic egress', async () => {
    const requestedModels: string[] = []
    const seenAuthHeaders: Array<string | null> = []

    const mockServer = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url)

        // 1. Keyless DuckDuckGo HTML endpoint
        if (url.pathname === '/ddg/html/') {
          const html = `
            <html><body>
              <div class="result">
                <a class="result__a" href="//duckduckgo.com/l/?uddg=${encodeURIComponent('https://bun.sh/docs/api/http')}">Bun HTTP Server Docs</a>
                <a class="result__snippet">Bun.serve provides a fast HTTP and WebSocket server in Zig.</a>
              </div>
              <div class="result">
                <a class="result__a" href="//duckduckgo.com/l/?uddg=${encodeURIComponent('https://blocked.example.com/spam')}">Blocked Result</a>
                <a class="result__snippet">Should be filtered out by blocked_domains.</a>
              </div>
            </body></html>
          `
          return new Response(html, {
            status: 200,
            headers: { 'Content-Type': 'text/html; charset=utf-8' },
          })
        }

        // 2. Local Ollama OpenAI-compatible /v1/chat/completions
        if (url.pathname === '/v1/chat/completions') {
          seenAuthHeaders.push(req.headers.get('authorization'))
          const body = (await req.json()) as {
            model: string
            stream?: boolean
            messages: Array<{ role: string; content: unknown }>
          }
          requestedModels.push(body.model)
          const flatPrompt = JSON.stringify(body.messages)

          if (body.stream) {
            const sse = [
              `data: ${JSON.stringify({
                id: 'chatcmpl-ollama-ws',
                choices: [
                  {
                    index: 0,
                    delta: {
                      role: 'assistant',
                      content:
                        'According to Bun HTTP Server Docs (https://bun.sh/docs/api/http), Bun.serve runs fast.',
                    },
                    finish_reason: null,
                  },
                ],
              })}\n\n`,
              `data: ${JSON.stringify({
                id: 'chatcmpl-ollama-ws',
                choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
                usage: { prompt_tokens: 45, completion_tokens: 18 },
              })}\n\n`,
              'data: [DONE]\n\n',
            ].join('')
            return new Response(sse, {
              status: 200,
              headers: { 'Content-Type': 'text/event-stream' },
            })
          }

          let replyText = '{"ok": true}'
          if (flatPrompt.includes('<matches>')) {
            replyText =
              '<matches>yes</matches><matched>Run unit tests</matched><confidence>high</confidence><reason>Matches test runner command</reason>'
          } else if (flatPrompt.includes('selected_memories')) {
            replyText = JSON.stringify({
              selected_memories: ['ollama_setup.md'],
            })
          }

          return Response.json({
            id: 'chatcmpl-ollama-side',
            model: body.model,
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: replyText },
                finish_reason: 'stop',
              },
            ],
            usage: { prompt_tokens: 32, completion_tokens: 16 },
          })
        }

        return new Response('Not found', { status: 404 })
      },
    })
    activeServers.push(mockServer)

    const baseOrigin = `http://127.0.0.1:${mockServer.port}`
    process.env.OLLAMA_BASE_URL = `${baseOrigin}/v1`
    process.env.OLLAMA_MODEL = 'qwen2.5-coder:14b'
    process.env.COPILOT_CLI_DDG_SEARCH_URL = `${baseOrigin}/ddg/html/`
    setProviderOverride('ollama')

    // Zero network preconnect on local zero-egress provider
    let preconnectCalls = 0
    const preconnected = await preconnectActiveProviderApi((async () => {
      preconnectCalls++
      return new Response()
    }) as unknown as typeof fetch)
    expect(preconnected).toBeNull()
    expect(preconnectCalls).toBe(0)

    // 1P cloud sync services short-circuit immediately with 0 network egress
    const remoteSettings = await fetchRemoteManagedSettings()
    expect(remoteSettings.success).toBe(false)
    const policyLimits = await fetchPolicyLimits()
    expect(policyLimits.success).toBe(true)
    expect(policyLimits.restrictions).toEqual({})
    expect(await fetchClaudeAiMcpConfigs()).toEqual({})

    // Auxiliary subsystem 1: Bash classifier uses local Ollama model without ANTHROPIC_API_KEY
    const bashVerdict = await classifyBashCommand({
      command: 'bun test',
      cwd: workDir,
      behavior: 'allow',
      descriptions: ['Run unit tests'],
    })
    expect(bashVerdict.matches).toBe(true)

    // Auxiliary subsystem 2: Prompt hook uses local Ollama model
    const hookResult = await execPromptHook(
      {
        type: 'prompt',
        prompt: 'Ensure payload is safe: $ARGUMENTS',
      },
      'PreToolUse',
      '{"tool":"Bash"}',
    )
    expect(hookResult.outcome).toBe('success')

    // Auxiliary subsystem 3: Memory relevance recall uses local Ollama model
    const memDir = join(workDir, 'memories')
    mkdirSync(memDir, { recursive: true })
    writeFileSync(
      join(memDir, 'ollama_setup.md'),
      '---\ndescription: Local Ollama setup notes\n---\nUse port 11434.\n',
      'utf8',
    )
    const memories = await findRelevantMemories(
      'How do I configure local Ollama?',
      memDir,
    )
    expect(memories.map(m => m.path)).toEqual([join(memDir, 'ollama_setup.md')])

    // Auxiliary subsystem 4: WebSearchTool uses keyless DuckDuckGo backend + active Ollama model synthesis
    const toolCtx: ToolUseContext = {
      options: {
        commands: [],
        debug: false,
        mainLoopModel: 'ollama:qwen2.5-coder:14b',
        tools: [],
        verbose: false,
        thinkingConfig: { type: 'disabled' },
        mcpClients: [],
        mcpResources: {},
        isNonInteractiveSession: true,
      },
      abortController: new AbortController(),
      readFileState: new Map(),
      getAppState: () => ({
        settings: {},
        verbose: false,
        mainLoopModel: 'ollama:qwen2.5-coder:14b',
        mainLoopModelForSession: null,
        statusLineText: undefined,
        expandedView: 'none',
        isBriefOnly: false,
        showExpandedTodos: false,
        toolPermissionContext: getEmptyToolPermissionContext(),
        agent: undefined,
        kairosActive: false,
        fastMode: false,
        effortValue: undefined,
        ultraplanEnabled: false,
        advisorModel: undefined,
        mcp: {
          clients: [],
          tools: [],
          commands: [],
          resources: {},
          pluginReconnectKey: 0,
        },
        plugins: {
          enabled: [],
          disabled: [],
          commands: [],
          errors: [],
          installationStatus: { marketplaces: [], plugins: [] },
          needsRefresh: false,
        },
        agentDefinitions: { activeAgents: [], allAgents: [] },
        fileHistory: { snapshots: [], trackedFiles: new Set(), snapshotSequence: 0 },
        attribution: { bashCount: 0, promptCount: 0 },
        todos: {},
        tasks: {},
        teamContext: undefined,
        inbox: { messages: [] },
        workerSandboxPermissions: { queue: [], selectedIndex: 0 },
        pendingWorkerRequest: null,
        pendingSandboxRequest: null,
        promptSuggestion: {
          text: null,
          promptId: null,
          shownAt: 0,
          acceptedAt: 0,
          generationRequestId: null,
        },
        speculation: { status: 'idle' },
        speculationSessionTimeSavedMs: 0,
        promptCoaching: { tip: null, shownAt: 0 },
        queuedCommands: [],
        standaloneAgentContext: undefined,
        viewSelectionMode: 'none',
        footerSelection: null,
        remoteConnectionStatus: 'disconnected',
        remoteBackgroundTaskCount: 0,
         teardownInProgress: false,
      }) as unknown as ReturnType<NonNullable<ToolUseContext['getAppState']>>,
      setAppState: () => {},
      messages: [],
    }

    const searchResult = await WebSearchTool.call(
      {
        query: 'Bun.serve HTTP server',
        blocked_domains: ['blocked.example.com'],
      },
      toolCtx,
      async () => ({ behavior: 'allow', updatedInput: {} }),
      undefined as never,
    )
    const serializedSearch = JSON.stringify(searchResult.data)
    expect(serializedSearch).toContain('https://bun.sh/docs/api/http')
    expect(serializedSearch).not.toContain('blocked.example.com')
    expect(serializedSearch).toContain('Bun.serve runs fast')

    // Every LLM call targeted our local qwen2.5-coder:14b model with no Claude model fallback
    expect(requestedModels.length).toBeGreaterThanOrEqual(4)
    for (const m of requestedModels) {
      expect(m).toBe('qwen2.5-coder:14b')
    }

    // Vendor-neutral Git attribution & HTTP User-Agents
    expect(getAttributionTexts('ollama:qwen2.5-coder:14b').commit).toContain(
      '<noreply@copilot-cli.local>',
    )
    expect(getUserAgent()).toContain('copilot-cli/')
    expect(getWebFetchUserAgent()).toContain('Copilot-User (copilot-cli/')
    expect(isProviderManagedEnvVar('OPENAI_API_KEY')).toBe(true)
    expect(isProviderManagedEnvVar('GEMINI_API_KEY')).toBe(true)
    expect(isProviderManagedEnvVar('COPILOT_CLI_API_BASE_URL')).toBe(true)
  })

  test('Gemini :countTokens, keyless local Whisper HTTP STT, cross-client MCP import, and OpenAI CI workflow work end-to-end', async () => {
    let geminiCountTokensCalled = false
    let whisperFormModel = ''
    let whisperWavHeader = ''

    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url)

        if (url.pathname.endsWith(':countTokens')) {
          geminiCountTokensCalled = true
          expect(req.headers.get('x-goog-api-key')).toBe('test-gemini-key')
          return Response.json({ totalTokens: 128 })
        }

        if (url.pathname === '/v1/audio/transcriptions') {
          const form = await req.formData()
          whisperFormModel = String(form.get('model') ?? '')
          const file = form.get('file') as Blob | null
          if (file) {
            const bytes = Buffer.from(await file.arrayBuffer())
            whisperWavHeader = bytes.subarray(0, 4).toString('ascii')
          }
          return Response.json({ text: 'refactor provider architecture cleanly' })
        }

        return new Response('Not found', { status: 404 })
      },
    })
    activeServers.push(server)

    const baseOrigin = `http://127.0.0.1:${server.port}`

    // 1. Gemini native :countTokens
    process.env.GEMINI_API_KEY = 'test-gemini-key'
    process.env.GEMINI_BASE_URL = `${baseOrigin}/v1beta`
    setProviderOverride('gemini')

    const counted = await countMessagesTokensWithApi(
      [{ role: 'user', content: 'Count tokens via Gemini native endpoint' }],
      [],
      'gemini-2.5-flash',
    )
    expect(geminiCountTokensCalled).toBe(true)
    expect(counted).toBe(128)
    expect(getAttributionTexts('gemini-2.5-pro').commit).toContain(
      '<noreply@google.com>',
    )

    // 2. Keyless local Whisper HTTP STT without claude.ai OAuth
    process.env.COPILOT_CLI_STT_BASE_URL = `${baseOrigin}/v1`
    setProviderOverride('ollama')

    const transcripts: Array<{ text: string; isFinal: boolean }> = []
    const conn = await connectVoiceStream(
      {
        onTranscript: (text, isFinal) => transcripts.push({ text, isFinal }),
        onError: err => {
          throw new Error(`Unexpected STT error: ${err}`)
        },
        onClose: () => {},
      },
      { language: 'en' },
    )
    expect(conn).not.toBeNull()
    conn!.send(Buffer.alloc(3200, 12))
    const finalizeSource = await conn!.finalize()
    expect(finalizeSource).toBe('post_closestream_endpoint')
    expect(whisperWavHeader).toBe('RIFF')
    expect(whisperFormModel).toBe('whisper-1')
    expect(transcripts).toEqual([
      { text: 'refactor provider architecture cleanly', isFinal: true },
    ])

    // 3. Cross-client MCP discovery from Cursor + Windsurf in isolated homeDir
    const fakeHome = join(workDir, 'fake-home')
    mkdirSync(join(fakeHome, '.cursor'), { recursive: true })
    writeFileSync(
      join(fakeHome, '.cursor', 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          'cursor-sqlite': { command: 'npx', args: ['-y', 'mcp-sqlite'] },
        },
      }),
      'utf8',
    )
    mkdirSync(join(fakeHome, '.codeium', 'windsurf'), { recursive: true })
    writeFileSync(
      join(fakeHome, '.codeium', 'windsurf', 'mcp_config.json'),
      JSON.stringify({
        mcpServers: {
          'windsurf-git': { command: 'npx', args: ['-y', 'mcp-git'] },
        },
      }),
      'utf8',
    )
    const importedMcp = readExternalClientMcpServers({
      client: 'all',
      homeDirOverride: fakeHome,
    })
    expect(Object.keys(importedMcp.servers).sort()).toEqual([
      'cursor-sqlite',
      'windsurf-git',
    ])

    // 4. Multi-vendor GitHub Actions workflow scaffolding for OpenAI
    setProviderOverride('openai')
    expect(getAttributionTexts('gpt-4.1').commit).toContain(
      '<noreply@openai.com>',
    )
    const repoDir = join(workDir, 'gh-repo')
    mkdirSync(repoDir, { recursive: true })
    const workflowFile = await scaffoldGithubActionWorkflow(repoDir, {
      provider: 'openai',
      workflowType: 'full',
      nodeOrBun: 'bun',
    })
    const workflowYaml = readFileSync(workflowFile, 'utf8')
    expect(workflowYaml).toContain('OPENAI_API_KEY')
    expect(workflowYaml).toContain('COPILOT_CLI_PROVIDER: openai')
    expect(workflowYaml).not.toContain('anthropics/claude-code-action')
  })
})
