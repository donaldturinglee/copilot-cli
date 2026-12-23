import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import {
  resetStateForTests,
  setCwdState,
  setOriginalCwd,
} from '../../src/bootstrap/state.js'
import { mcpImportFromClientHandler } from '../../src/cli/handlers/mcp.js'
import {
  buildGithubActionWorkflowYaml,
  installGithubAppCommand,
  parseInstallGithubAppArgs,
  setGithubAppExecOverrideForTests,
} from '../../src/commands/install_github_app/index.js'
import { createCliProgram, registerMainRuntimeHooks } from '../../src/main.js'
import {
  getMcpConfigsByScope,
  resetEnterpriseMcpConfigCache,
} from '../../src/services/mcp/config.js'
import {
  CLAUDE_CODE_GUIDE_AGENT,
  CLAUDE_CODE_GUIDE_AGENT_TYPE,
} from '../../src/tools/agent_tool/built_in/claude_code_guide_agent.js'
import { STATUSLINE_SETUP_AGENT } from '../../src/tools/agent_tool/built_in/statusline_setup.js'
import type { LocalJsxCommandContext } from '../../src/types/command.js'
import type { ToolUseContext } from '../../src/types/forward.js'
import {
  getClaudeDesktopConfigPaths,
  readClaudeDesktopMcpServers,
} from '../../src/utilities/claude_desktop.js'
import { getClaudeConfigHomeDir } from '../../src/utilities/env_utils.js'
import {
  buildMultiVendorCopilotWorkflowYaml,
  DEFAULT_GITHUB_ACTION_WORKFLOW,
  getDefaultSecretNameForProvider,
} from '../../src/utilities/github/workflow_templates.js'
import {
  EXTERNAL_MCP_CLIENT_IDS,
  getExternalMcpClientConfigPaths,
  parseExternalMcpServersFromJson,
  readExternalClientMcpServers,
} from '../../src/utilities/mcp_client_import.js'
import {
  resetProviderOverridesForTesting,
  setProviderOverride,
} from '../../src/utilities/model/providers.js'
import { resetSettingsCache } from '../../src/utilities/settings/settings_cache.js'

function writeJsonFile(filePath: string, data: unknown): void {
  mkdirSync(dirname(filePath), { recursive: true })
  writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
}

function safeRmTempDir(dirPath: string): void {
  try {
    rmSync(dirPath, {
      recursive: true,
      force: true,
      maxRetries: 8,
      retryDelay: 50,
    })
  } catch {
    // Windows file watchers started by CLI preAction hooks may hold transient handles.
  }
}

function makeDummyCommandContext(): ToolUseContext & LocalJsxCommandContext {
  return {
    abortController: new AbortController(),
    messages: [],
    readFileState: new Map(),
    setMessages: () => {},
    options: {
      ideInstallationStatus: null,
      theme: 'dark',
    },
    onChangeApiKey: () => {},
  } as unknown as ToolUseContext & LocalJsxCommandContext
}

describe('Phase 15 — Multi-Vendor GitHub Workflows, Cross-Client MCP Importer, & Guide/Statusline Agents', () => {
  let workDir: string
  let configDir: string
  let homeDir: string
  let prevClaudeConfigDir: string | undefined

  beforeEach(() => {
    prevClaudeConfigDir = process.env.CLAUDE_CONFIG_DIR
    workDir = mkdtempSync(join(tmpdir(), 'copilot-p15-work-'))
    configDir = mkdtempSync(join(tmpdir(), 'copilot-p15-cfg-'))
    homeDir = mkdtempSync(join(tmpdir(), 'copilot-p15-home-'))
    process.env.CLAUDE_CONFIG_DIR = configDir
    getClaudeConfigHomeDir.cache.clear?.()

    resetStateForTests()
    resetProviderOverridesForTesting()
    resetSettingsCache()
    resetEnterpriseMcpConfigCache()
    setGithubAppExecOverrideForTests(undefined)

    setOriginalCwd(workDir)
    setCwdState(workDir)
  })

  afterEach(() => {
    setGithubAppExecOverrideForTests(undefined)
    resetProviderOverridesForTesting()
    resetEnterpriseMcpConfigCache()
    resetSettingsCache()
    resetStateForTests()

    if (prevClaudeConfigDir === undefined) {
      delete process.env.CLAUDE_CONFIG_DIR
    } else {
      process.env.CLAUDE_CONFIG_DIR = prevClaudeConfigDir
    }
    getClaudeConfigHomeDir.cache.clear?.()

    safeRmTempDir(workDir)
    safeRmTempDir(configDir)
    safeRmTempDir(homeDir)
  })

  test('getDefaultSecretNameForProvider maps each provider family to its canonical secret name', () => {
    expect(getDefaultSecretNameForProvider('openai')).toBe('OPENAI_API_KEY')
    expect(getDefaultSecretNameForProvider('openrouter')).toBe(
      'OPENROUTER_API_KEY',
    )
    expect(getDefaultSecretNameForProvider('gemini')).toBe('GEMINI_API_KEY')
    expect(getDefaultSecretNameForProvider('ollama')).toBe('LOCAL_LLM_API_KEY')
    expect(getDefaultSecretNameForProvider('lmstudio')).toBe(
      'LOCAL_LLM_API_KEY',
    )
    expect(getDefaultSecretNameForProvider('vllm')).toBe('LOCAL_LLM_API_KEY')
    expect(getDefaultSecretNameForProvider('local')).toBe('LOCAL_LLM_API_KEY')
    expect(getDefaultSecretNameForProvider('firstParty')).toBe(
      'ANTHROPIC_API_KEY',
    )
    expect(getDefaultSecretNameForProvider('bedrock')).toBe(
      'ANTHROPIC_API_KEY',
    )
    expect(getDefaultSecretNameForProvider('vertex')).toBe('ANTHROPIC_API_KEY')
    expect(getDefaultSecretNameForProvider('foundry')).toBe(
      'ANTHROPIC_API_KEY',
    )
    expect(DEFAULT_GITHUB_ACTION_WORKFLOW).toContain(
      'uses: anthropics/claude-code-action@beta',
    )
  })

  test('buildGithubActionWorkflowYaml & buildMultiVendorCopilotWorkflowYaml generate vendor-neutral @copilot YAML for non-Anthropic providers and preserve anthropics/claude-code-action@beta for firstParty', () => {
    const openaiYaml = buildGithubActionWorkflowYaml({
      provider: 'openai',
      workflowType: 'review',
      model: 'gpt-4.1',
      nodeOrBun: 'bun',
      branches: ['main', 'develop'],
    })
    expect(openaiYaml).toContain('name: Copilot CLI Assistant (review)')
    expect(openaiYaml).toContain('OPENAI_API_KEY: ${{ secrets.OPENAI_API_KEY }}')
    expect(openaiYaml).toContain('COPILOT_CLI_PROVIDER: openai')
    expect(openaiYaml).toContain('COPILOT_CLI_MODEL: gpt-4.1')
    expect(openaiYaml).toContain('copilot --provider openai -p')
    expect(openaiYaml).toContain('--model gpt-4.1')
    expect(openaiYaml).toContain("contains(github.event.comment.body, '@copilot')")
    expect(openaiYaml).toContain('branches: [main, develop]')
    expect(openaiYaml).not.toContain('anthropics/claude-code-action')
    expect(openaiYaml).not.toContain('anthropic_api_key')
    expect(openaiYaml).not.toContain('@claude')

    const geminiYaml = buildGithubActionWorkflowYaml({
      provider: 'gemini',
      workflowType: 'mention',
      nodeOrBun: 'node',
    })
    expect(geminiYaml).toContain('name: Copilot CLI Assistant (mention)')
    expect(geminiYaml).toContain('GEMINI_API_KEY: ${{ secrets.GEMINI_API_KEY }}')
    expect(geminiYaml).toContain('COPILOT_CLI_PROVIDER: gemini')
    expect(geminiYaml).toContain('copilot --provider gemini -p')
    expect(geminiYaml).toContain('actions/setup-node@v4')
    expect(geminiYaml).not.toContain('anthropics/claude-code-action')
    expect(geminiYaml).not.toContain('anthropic_api_key')

    const customTriggerYaml = buildMultiVendorCopilotWorkflowYaml({
      provider: 'openrouter',
      workflowType: 'pr-review',
      triggerHandle: '@ai-bot',
    })
    expect(customTriggerYaml).toContain(
      'OPENROUTER_API_KEY: ${{ secrets.OPENROUTER_API_KEY }}',
    )
    expect(customTriggerYaml).toContain(
      "contains(github.event.comment.body, '@ai-bot')",
    )
    expect(customTriggerYaml).not.toContain('anthropics/claude-code-action')

    // Runtime active provider fallback when options.provider is omitted
    setProviderOverride('gemini')
    const activeProviderYaml = buildGithubActionWorkflowYaml({
      workflowType: 'full',
    })
    expect(activeProviderYaml).toContain('COPILOT_CLI_PROVIDER: gemini')
    expect(activeProviderYaml).toContain('secrets.GEMINI_API_KEY')
    expect(activeProviderYaml).not.toContain('anthropics/claude-code-action')
    resetProviderOverridesForTesting()

    // Anthropic firstParty preserves anthropics/claude-code-action@beta
    const anthropicYaml = buildGithubActionWorkflowYaml({
      provider: 'firstParty',
      workflowType: 'full',
    })
    expect(anthropicYaml).toContain('uses: anthropics/claude-code-action@beta')
    expect(anthropicYaml).toContain(
      'anthropic_api_key: ${{ secrets.ANTHROPIC_API_KEY }}',
    )
  })

  test('parseInstallGithubAppArgs and installGithubAppCommand parse --provider and --model and write vendor-neutral workflows', async () => {
    const parsed1 = parseInstallGithubAppArgs(
      '--write-workflow --workflow-type mention --provider openai --model gpt-4.1 --runtime node acme/service',
    )
    expect(parsed1).toEqual({
      checkOnly: false,
      writeWorkflow: true,
      workflowType: 'mention',
      provider: 'openai',
      model: 'gpt-4.1',
      nodeOrBun: 'node',
      repo: 'acme/service',
    })

    const parsed2 = parseInstallGithubAppArgs(
      '--provider=google --model=gemini-2.5-pro --secret=CUSTOM_GEMINI_SECRET',
    )
    expect(parsed2.provider).toBe('gemini')
    expect(parsed2.model).toBe('gemini-2.5-pro')
    expect(parsed2.secretName).toBe('CUSTOM_GEMINI_SECRET')

    if (installGithubAppCommand.type === 'local') {
      const mod = await installGithubAppCommand.load()
      const res = await mod.call(
        '--write-workflow --provider openai --model gpt-4.1 --workflow-type review --repo acme/multi-vendor',
        makeDummyCommandContext(),
      )
      expect(res.type).toBe('text')
      if (res.type === 'text') {
        expect(res.value).toContain('provider: openai')
        expect(res.value).toContain('secret: OPENAI_API_KEY')
      }
      const workflowFile = join(workDir, '.github', 'workflows', 'claude.yml')
      expect(existsSync(workflowFile)).toBe(true)
      const content = readFileSync(workflowFile, 'utf8')
      expect(content).toContain('COPILOT_CLI_PROVIDER: openai')
      expect(content).toContain('COPILOT_CLI_MODEL: gpt-4.1')
      expect(content).not.toContain('anthropics/claude-code-action')
    }
  })

  test('readExternalClientMcpServers & mcpImportFromClientHandler discover and import MCP servers from Cursor, VS Code (mcp.json & settings.json), Windsurf, and Claude Desktop', async () => {
    expect(EXTERNAL_MCP_CLIENT_IDS).toEqual([
      'claude-desktop',
      'cursor',
      'vscode',
      'windsurf',
    ])

    const cursorPaths = getExternalMcpClientConfigPaths('cursor', homeDir)
    const vscodePaths = getExternalMcpClientConfigPaths('vscode', homeDir)
    const windsurfPaths = getExternalMcpClientConfigPaths('windsurf', homeDir)
    const claudePaths = getExternalMcpClientConfigPaths(
      'claude-desktop',
      homeDir,
    )

    expect(cursorPaths).toEqual([join(homeDir, '.cursor', 'mcp.json')])
    expect(windsurfPaths).toEqual([
      join(homeDir, '.codeium', 'windsurf', 'mcp_config.json'),
    ])
    expect(vscodePaths.length).toBe(2)
    expect(vscodePaths[0]?.endsWith('mcp.json')).toBe(true)
    expect(vscodePaths[1]?.endsWith('settings.json')).toBe(true)
    expect(claudePaths.length).toBe(1)
    expect(claudePaths[0]?.endsWith('claude_desktop_config.json')).toBe(true)

    // 1. Cursor (~/.cursor/mcp.json)
    writeJsonFile(cursorPaths[0]!, {
      mcpServers: {
        'cursor-fs': {
          command: 'npx',
          args: ['-y', '@modelcontextprotocol/server-filesystem', '/workspace'],
        },
      },
    })

    // 2. VS Code mcp.json ({ servers: ... } with explicit stdio + bare { url })
    writeJsonFile(vscodePaths[0]!, {
      servers: {
        'vscode-git': {
          type: 'stdio',
          command: 'uvx',
          args: ['mcp-server-git'],
          env: { GIT_TRACE: '0', PORT: 9001 },
        },
        'vscode-remote': {
          url: 'https://mcp.example.com/v1',
          headers: { Authorization: 'Bearer tok_test' },
        },
      },
    })

    // 3. VS Code settings.json ({ mcp: { servers: ... } })
    writeJsonFile(vscodePaths[1]!, {
      'editor.fontSize': 14,
      mcp: {
        servers: {
          'vscode-settings-sse': {
            type: 'sse',
            url: 'http://127.0.0.1:4100/sse',
          },
        },
      },
    })

    // 4. Windsurf (~/.codeium/windsurf/mcp_config.json)
    writeJsonFile(windsurfPaths[0]!, {
      mcpServers: {
        'windsurf-memory': {
          command: 'node',
          args: ['memory-server.js'],
        },
      },
    })

    // 5. Claude Desktop (claude_desktop_config.json)
    writeJsonFile(claudePaths[0]!, {
      mcpServers: {
        'desktop-sqlite': {
          command: 'uvx',
          args: ['mcp-server-sqlite', '--db-path', 'test.db'],
        },
      },
    })

    // Verify individual client discovery
    const cursorRes = readExternalClientMcpServers({
      client: 'cursor',
      homeDirOverride: homeDir,
    })
    expect(Object.keys(cursorRes.servers)).toEqual(['cursor-fs'])

    const vscodeRes = readExternalClientMcpServers({
      client: 'vscode',
      homeDirOverride: homeDir,
    })
    expect(vscodeRes.paths.length).toBe(2)
    expect(Object.keys(vscodeRes.servers).sort()).toEqual([
      'vscode-git',
      'vscode-remote',
      'vscode-settings-sse',
    ])
    expect(vscodeRes.servers['vscode-remote']).toEqual({
      type: 'http',
      url: 'https://mcp.example.com/v1',
      headers: { Authorization: 'Bearer tok_test' },
    })
    expect(vscodeRes.servers['vscode-git']).toEqual({
      type: 'stdio',
      command: 'uvx',
      args: ['mcp-server-git'],
      env: { GIT_TRACE: '0', PORT: '9001' },
    })

    const windsurfRes = readExternalClientMcpServers({
      client: 'windsurf',
      homeDirOverride: homeDir,
    })
    expect(Object.keys(windsurfRes.servers)).toEqual(['windsurf-memory'])

    const desktopCompat = readClaudeDesktopMcpServers(claudePaths[0])
    expect(desktopCompat.path).toBe(claudePaths[0]!)
    expect(Object.keys(desktopCompat.servers)).toEqual(['desktop-sqlite'])
    expect(getClaudeDesktopConfigPaths().length).toBeGreaterThan(0)

    // Verify combined 'all' discovery
    const allRes = readExternalClientMcpServers({
      client: 'all',
      homeDirOverride: homeDir,
    })
    expect(allRes.paths.length).toBe(5)
    expect(Object.keys(allRes.servers).sort()).toEqual([
      'cursor-fs',
      'desktop-sqlite',
      'vscode-git',
      'vscode-remote',
      'vscode-settings-sse',
      'windsurf-memory',
    ])

    // Verify parseExternalMcpServersFromJson handles ws:// URLs and ignores invalid entries
    const normalizedWs = parseExternalMcpServersFromJson({
      servers: {
        liveWs: { url: 'wss://realtime.example.com/mcp' },
        broken: { args: ['missing-command'] },
      },
    })
    expect(normalizedWs).toEqual({
      liveWs: { type: 'ws', url: 'wss://realtime.example.com/mcp' },
    })

    // Verify mcpImportFromClientHandler imports all 6 discovered servers into project scope (.mcp.json)
    const stdoutChunks: string[] = []
    const origWrite = process.stdout.write.bind(process.stdout)
    process.stdout.write = ((chunk: string | Uint8Array) => {
      stdoutChunks.push(
        typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'),
      )
      return true
    }) as typeof process.stdout.write

    try {
      await mcpImportFromClientHandler('all', {
        scope: 'project',
        homeDirOverride: homeDir,
      })
    } finally {
      process.stdout.write = origWrite
    }

    expect(stdoutChunks.join('')).toContain(
      'Imported 6 MCP server(s) from all',
    )
    const projectMcp = getMcpConfigsByScope('project')
    expect(Object.keys(projectMcp.servers).sort()).toEqual([
      'cursor-fs',
      'desktop-sqlite',
      'vscode-git',
      'vscode-remote',
      'vscode-settings-sse',
      'windsurf-memory',
    ])

    // Verify explicit --config-path import into user scope
    const customConfigFile = join(workDir, 'custom-vscode-mcp.json')
    writeJsonFile(customConfigFile, {
      servers: {
        'custom-http-srv': {
          url: 'https://custom.example.org/mcp',
        },
      },
    })
    const origWrite2 = process.stdout.write.bind(process.stdout)
    process.stdout.write = (() => true) as typeof process.stdout.write
    try {
      await mcpImportFromClientHandler('vscode', {
        scope: 'user',
        configPath: customConfigFile,
      })
    } finally {
      process.stdout.write = origWrite2
    }
    const userMcp = getMcpConfigsByScope('user')
    expect(userMcp.servers['custom-http-srv']?.type).toBe('http')

    // Reject unknown client or scope
    await expect(
      mcpImportFromClientHandler('unknown-ide', { scope: 'local' }),
    ).rejects.toThrow('Invalid client')
    await expect(
      mcpImportFromClientHandler('cursor', { scope: 'invalid-scope' }),
    ).rejects.toThrow('Invalid --scope')
  })

  test('CLAUDE_CODE_GUIDE_AGENT, STATUSLINE_SETUP_AGENT, and createCliProgram expose multi-vendor guidance and mcp import-from-client CLI command', async () => {
    expect(CLAUDE_CODE_GUIDE_AGENT_TYPE).toBe('claude-code-guide')
    expect(CLAUDE_CODE_GUIDE_AGENT.agentType).toBe('claude-code-guide')
    expect(CLAUDE_CODE_GUIDE_AGENT.whenToUse).toContain('OpenAI')
    expect(CLAUDE_CODE_GUIDE_AGENT.whenToUse).toContain('Gemini')
    expect(CLAUDE_CODE_GUIDE_AGENT.whenToUse).toContain('Ollama')
    expect(CLAUDE_CODE_GUIDE_AGENT.whenToUse).toContain('Agent SDK')
    expect(CLAUDE_CODE_GUIDE_AGENT.whenToUse).toContain('MCP')
    expect(CLAUDE_CODE_GUIDE_AGENT.whenToUse).toContain('hooks')
    expect(CLAUDE_CODE_GUIDE_AGENT.whenToUse).toContain('skills')

    const guidePrompt = CLAUDE_CODE_GUIDE_AGENT.getSystemPrompt()
    expect(guidePrompt).toContain('Multi-Vendor Provider Architecture')
    expect(guidePrompt).toContain(
      '--provider <openai|openrouter|gemini|ollama|lmstudio|vllm|local|firstParty|bedrock|vertex|foundry>',
    )
    expect(guidePrompt).toContain('--api-base-url <url>')
    expect(guidePrompt).toContain('/provider')
    expect(guidePrompt).toContain('openai:gpt-4.1')
    expect(guidePrompt).toContain('gemini:gemini-2.5-pro')
    expect(guidePrompt).toContain('ollama:qwen2.5-coder:7b')
    expect(guidePrompt).toContain('OPENAI_API_KEY')
    expect(guidePrompt).toContain('GEMINI_API_KEY')
    expect(guidePrompt).toContain('OPENROUTER_API_KEY')
    expect(guidePrompt).toContain('OLLAMA_HOST')
    expect(guidePrompt).toContain('COPILOT_CLI_MODEL')
    expect(guidePrompt).toContain('INSTRUCTIONS.md')
    expect(guidePrompt).toContain('CLAUDE.md')

    expect(STATUSLINE_SETUP_AGENT.agentType).toBe('statusline-setup')
    expect(STATUSLINE_SETUP_AGENT.model).toBe('sonnet')
    const statuslinePrompt = STATUSLINE_SETUP_AGENT.getSystemPrompt()
    expect(statuslinePrompt).toContain(
      'multi-vendor model & cost JSON metadata on stdin',
    )

    // Verify CLI command registration on `copilot mcp import-from-client [client]`
    const program = createCliProgram(['node', 'copilot'])
    const mcpCmd = program.commands.find(cmd => cmd.name() === 'mcp')
    expect(mcpCmd).toBeDefined()

    const importCmd = mcpCmd?.commands.find(
      cmd => cmd.name() === 'import-from-client',
    )
    expect(importCmd).toBeDefined()
    expect(importCmd?.description()).toContain('Cursor')
    expect(importCmd?.description()).toContain('VS Code')
    expect(importCmd?.description()).toContain('Windsurf')
    expect(importCmd?.description()).toContain('Claude Desktop')

    const optionFlags = importCmd?.options.map(o => o.long) ?? []
    expect(optionFlags).toContain('--scope')
    expect(optionFlags).toContain('--config-path')

    // Ensure add-from-claude-desktop remains registered alongside import-from-client
    const legacyDesktopCmd = mcpCmd?.commands.find(
      cmd => cmd.name() === 'add-from-claude-desktop',
    )
    expect(legacyDesktopCmd).toBeDefined()

    // Verify subcommand action dispatch wiring for mcp:import-from-client
    const dispatchState: {
      captured: {
        client?: unknown
        opts?: Record<string, unknown>
      } | null
    } = { captured: null }
    registerMainRuntimeHooks({
      subcommandHandlers: {
        'mcp:import-from-client': async (...args: unknown[]) => {
          dispatchState.captured = {
            client: args[0],
            opts: args[1] as Record<string, unknown>,
          }
        },
      },
    })
    try {
      await program.parseAsync([
        'node',
        'copilot',
        'mcp',
        'import-from-client',
        'cursor',
        '--scope',
        'user',
        '--config-path',
        '/tmp/cursor-mcp.json',
      ])
    } finally {
      registerMainRuntimeHooks({
        subcommandHandlers: {
          'mcp:import-from-client': undefined as unknown as (
            ...args: unknown[]
          ) => Promise<void>,
        },
      })
    }
    expect(dispatchState.captured).toEqual({
      client: 'cursor',
      opts: {
        scope: 'user',
        configPath: '/tmp/cursor-mcp.json',
      },
    })
  })
})
