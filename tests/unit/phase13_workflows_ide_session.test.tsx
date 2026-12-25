import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import type { UUID } from 'crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs'
import type { AddressInfo } from 'net'
import { tmpdir } from 'os'
import { join } from 'path'
import React from 'react'
import { PassThrough } from 'stream'
import { WebSocketServer } from 'ws'
import {
  getSessionId,
  resetStateForTests,
  setCwdState,
  setOriginalCwd,
} from '../../src/bootstrap/state.js'
import {
  getActiveIdeConnection,
  IdePicker,
  ideCommand,
  resetIdeConnectionStateForTests,
} from '../../src/commands/ide/index.js'
import {
  detectVerifierTargets,
  initVerifiersCommand,
} from '../../src/commands/init_verifiers/index.js'
import {
  insightsCommand,
  parseInsightsCommandArgs,
} from '../../src/commands/insights/index.js'
import {
  buildGithubActionWorkflowYaml,
  GithubAppSetupWizard,
  inspectGithubAppPrerequisites,
  installGithubAppCommand,
  scaffoldGithubActionWorkflow,
  setGithubAppExecOverrideForTests,
} from '../../src/commands/install_github_app/index.js'
import {
  fetchGithubPrComments,
  formatPrCommentsMarkdown,
  prCommentsCommand,
  setPrCommentsExecOverrideForTests,
} from '../../src/commands/pr_comments/index.js'
import { ThemeProvider } from '../../src/components/design_system/theme_provider.js'
import { OverlayProvider } from '../../src/context/overlay_context.js'
import { useDiffInIde } from '../../src/hooks/use_diff_in_ide.js'
import {
  formatIdeSelectionAttachment,
  publishIdeSelection,
  useIdeSelection,
} from '../../src/hooks/use_ide_selection.js'
import { render } from '../../src/ink/root.js'
import { KeybindingSetup } from '../../src/keybindings/keybinding_provider_setup.js'
import type { LocalJsxCommandContext } from '../../src/types/command.js'
import type { ToolUseContext } from '../../src/types/forward.js'
import type { LogOption } from '../../src/types/logs.js'
import type {
  AssistantMessage,
  Message,
  UserMessage,
} from '../../src/types/message.js'
import { getClaudeConfigHomeDir } from '../../src/utilities/env_utils.js'
import { IdeBridgeClient } from '../../src/utilities/ide.js'
import {
  analyzeSessionsInsights,
  renderInsightsHtmlReport,
  renderInsightsTextSummary,
} from '../../src/utilities/insights_analyzer.js'
import { forkConversationSession } from '../../src/utilities/session_branch.js'
import {
  getLastSessionLog,
  loadMessageLogs,
  resetSessionStorageForTests,
} from '../../src/utilities/session_storage.js'
import { resetSettingsCache } from '../../src/utilities/settings/settings_cache.js'
import {
  answerSideQuestion,
  formatSideQuestionResponse,
  parseSideQuestion,
} from '../../src/utilities/side_question.js'

function createTestStreams(columns = 100, rows = 36) {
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
    <ThemeProvider>
      <OverlayProvider>
        <KeybindingSetup enableWatcher={false}>{children}</KeybindingSetup>
      </OverlayProvider>
    </ThemeProvider>
  )
}

function makeUserMsg(
  uuid: UUID,
  text: string,
  timestamp = '2026-04-08T14:20:00.000Z',
): UserMessage {
  return {
    type: 'user',
    uuid,
    timestamp,
    message: {
      role: 'user',
      content: text,
    },
  }
}

function makeAssistantMsg(
  uuid: UUID,
  text: string,
  toolUses: Array<{ id: string; name: string; input: Record<string, unknown> }> = [],
  timestamp = '2026-04-08T14:21:00.000Z',
): AssistantMessage {
  return {
    type: 'assistant',
    uuid,
    timestamp,
    requestId: 'req_test_1',
    message: {
      id: `msg_${uuid}`,
      type: 'message',
      role: 'assistant',
      model: 'claude-sonnet-4-6',
      stop_reason: 'end_turn',
      stop_sequence: null,
      content: [
        ...(text ? [{ type: 'text', text, citations: null }] : []),
        ...toolUses.map(tu => ({
          type: 'tool_use' as const,
          id: tu.id,
          name: tu.name,
          input: tu.input,
        })),
      ],
      usage: {
        input_tokens: 1200,
        output_tokens: 450,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
        cache_creation: null,
        server_tool_use: null,
        service_tier: null,
      },
    } as unknown as AssistantMessage['message'],
  }
}

function makeDummyToolUseContext(
  messages: Message[] = [],
): ToolUseContext & LocalJsxCommandContext {
  return {
    abortController: new AbortController(),
    messages,
    readFileState: new Map(),
    setMessages: () => {},
    options: {
      ideInstallationStatus: null,
      theme: 'dark',
    },
    onChangeApiKey: () => {},
  } as unknown as ToolUseContext & LocalJsxCommandContext
}

describe('Phase 13 Workstream 5 — Engineering Workflows, Rich IDE Bridge, Session Fork, Ephemeral /btw, & /insights', () => {
  let workDir: string
  let configDir: string
  let prevClaudeConfigDir: string | undefined
  const cleanups: Array<() => Promise<void>> = []

  beforeEach(() => {
    prevClaudeConfigDir = process.env.COPILOT_CONFIG_DIR
    workDir = mkdtempSync(join(tmpdir(), 'copilot-p13-work-'))
    configDir = mkdtempSync(join(tmpdir(), 'copilot-p13-cfg-'))
    process.env.COPILOT_CONFIG_DIR = configDir
    getClaudeConfigHomeDir.cache.clear?.()

    resetStateForTests()
    resetSettingsCache()
    resetSessionStorageForTests()
    resetIdeConnectionStateForTests()
    setPrCommentsExecOverrideForTests(undefined)
    setGithubAppExecOverrideForTests(undefined)

    setOriginalCwd(workDir)
    setCwdState(workDir)
  })

  afterEach(async () => {
    setPrCommentsExecOverrideForTests(undefined)
    setGithubAppExecOverrideForTests(undefined)
    resetIdeConnectionStateForTests()
    resetSessionStorageForTests()
    resetSettingsCache()
    resetStateForTests()

    while (cleanups.length > 0) {
      const fn = cleanups.pop()
      if (fn) await fn().catch(() => {})
    }

    if (prevClaudeConfigDir === undefined) {
      delete process.env.COPILOT_CONFIG_DIR
    } else {
      process.env.COPILOT_CONFIG_DIR = prevClaudeConfigDir
    }
    getClaudeConfigHomeDir.cache.clear?.()

    rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 })
    rmSync(configDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 })
  })

  test('fetchGithubPrComments, formatPrCommentsMarkdown, and prCommentsCommand handle live gh payloads and offline fallback', async () => {
    const calls: Array<{ cmd: string; args: string[] }> = []
    const mockExec = async (cmd: string, args: string[]) => {
      calls.push({ cmd, args })
      if (args[0] === 'pr' && args[1] === 'view') {
        return {
          exitCode: 0,
          stderr: '',
          stdout: JSON.stringify({
            number: 142,
            title: 'Add streaming IDE diff bridge',
            url: 'https://github.com/acme/copilot-cli/pull/142',
          }),
        }
      }
      if (args[0] === 'api' && args[1]?.includes('/issues/142/comments')) {
        return {
          exitCode: 0,
          stderr: '',
          stdout: JSON.stringify([
            {
              user: { login: 'reviewer-one' },
              body: 'Please verify WebSocket reconnect handling.',
              created_at: '2026-04-08T10:00:00Z',
            },
          ]),
        }
      }
      if (args[0] === 'api' && args[1]?.includes('/pulls/142/comments')) {
        return {
          exitCode: 0,
          stderr: '',
          stdout: JSON.stringify([
            {
              user: { login: 'architect-two' },
              body: 'Guard against closed socket before sending JSON-RPC frame.',
              path: 'src/utilities/ide.ts',
              line: 192,
              diff_hunk: '@@ -190,4 +190,6 @@\n+  ws.send(payload)',
            },
          ]),
        }
      }
      return { exitCode: 1, stdout: '', stderr: 'unexpected call' }
    }

    const prData = await fetchGithubPrComments({
      prNumber: 142,
      execFn: mockExec,
    })
    expect(prData.prNumber).toBe(142)
    expect(prData.title).toBe('Add streaming IDE diff bridge')
    expect(prData.issueComments).toEqual([
      {
        author: 'reviewer-one',
        body: 'Please verify WebSocket reconnect handling.',
        createdAt: '2026-04-08T10:00:00Z',
      },
    ])
    expect(prData.reviewComments).toEqual([
      {
        author: 'architect-two',
        body: 'Guard against closed socket before sending JSON-RPC frame.',
        path: 'src/utilities/ide.ts',
        line: 192,
        diffHunk: '@@ -190,4 +190,6 @@\n+  ws.send(payload)',
      },
    ])

    const md = formatPrCommentsMarkdown(prData)
    expect(md).toContain('## Pull Request #142: Add streaming IDE diff bridge')
    expect(md).toContain('@reviewer-one')
    expect(md).toContain('`src/utilities/ide.ts:192`')
    expect(md).toContain('ws.send(payload)')

    // Command prompt generation with successful fetch
    expect(prCommentsCommand.type).toBe('prompt')
    expect(prCommentsCommand.name).toBe('pr-comments')
    expect(prCommentsCommand.aliases).toContain('pr_comments')

    setPrCommentsExecOverrideForTests(mockExec)
    if (prCommentsCommand.type === 'prompt') {
      const blocks = await prCommentsCommand.getPromptForCommand(
        '142 focus on ide.ts',
        makeDummyToolUseContext(),
      )
      expect(blocks.length).toBe(1)
      const firstBlock = blocks[0]!
      expect(firstBlock.type).toBe('text')
      if (firstBlock.type === 'text') {
        expect(firstBlock.text).toContain('Pull Request #142')
        expect(firstBlock.text).toContain('src/utilities/ide.ts:192')
        expect(firstBlock.text).toContain('focus on ide.ts')
      }

      // Offline / unauthenticated fallback
      setPrCommentsExecOverrideForTests(async () => ({
        exitCode: 1,
        stdout: '',
        stderr: 'gh: To get started with GitHub CLI, please run: gh auth login',
      }))
      const fallbackBlocks = await prCommentsCommand.getPromptForCommand(
        '99 --repo acme/offline',
        makeDummyToolUseContext(),
      )
      const fb = fallbackBlocks[0]!
      expect(fb.type).toBe('text')
      if (fb.type === 'text') {
        expect(fb.text).toContain('gh pr view 99 --repo acme/offline')
        expect(fb.text).toContain('gh api repos/{owner}/{repo}/pulls/{number}/comments')
      }
    }
  })

  test('detectVerifierTargets and initVerifiersCommand tailor E2E verifier prompts across multi-stack workspaces', async () => {
    // 1. Full-stack Node/TS project (Next.js + Express + CLI bin)
    const fullStackDir = join(workDir, 'fullstack-app')
    mkdirSync(join(fullStackDir, 'src', 'pages'), { recursive: true })
    mkdirSync(join(fullStackDir, 'src', 'routes'), { recursive: true })
    mkdirSync(join(fullStackDir, 'bin'), { recursive: true })
    writeFileSync(
      join(fullStackDir, 'package.json'),
      JSON.stringify({
        name: 'fullstack-app',
        bin: { 'fs-cli': './bin/run.js' },
        dependencies: {
          next: '^15.0.0',
          react: '^19.0.0',
          express: '^5.0.0',
          commander: '^13.0.0',
        },
      }),
      'utf8',
    )

    const detectedFull = await detectVerifierTargets(fullStackDir)
    expect(detectedFull.hasWebFrontend).toBe(true)
    expect(detectedFull.hasHttpApi).toBe(true)
    expect(detectedFull.hasCliBinary).toBe(true)
    expect(detectedFull.detectedFrameworks).toEqual(
      expect.arrayContaining(['Next.js', 'React', 'Express', 'Commander']),
    )
    expect(detectedFull.suggestedVerifiers.map(v => v.kind)).toEqual([
      'web-playwright',
      'api-http',
      'cli-harness',
    ])

    // 2. Python FastAPI + Typer project
    const pyDir = join(workDir, 'py-service')
    mkdirSync(pyDir, { recursive: true })
    writeFileSync(
      join(pyDir, 'pyproject.toml'),
      '[project]\nname = "svc"\ndependencies = ["fastapi>=0.115", "typer>=0.12"]\n[project.scripts]\nsvc = "svc.cli:app"\n',
      'utf8',
    )
    const detectedPy = await detectVerifierTargets(pyDir)
    expect(detectedPy.hasWebFrontend).toBe(false)
    expect(detectedPy.hasHttpApi).toBe(true)
    expect(detectedPy.hasCliBinary).toBe(true)
    expect(detectedPy.detectedFrameworks).toEqual(
      expect.arrayContaining(['FastAPI', 'Typer']),
    )

    // 3. initVerifiersCommand prompt generation referencing .copilot/skills/
    expect(initVerifiersCommand.name).toBe('init-verifiers')
    expect(initVerifiersCommand.type).toBe('prompt')
    if (initVerifiersCommand.type === 'prompt') {
      const promptBlocks = await initVerifiersCommand.getPromptForCommand(
        fullStackDir,
        makeDummyToolUseContext(),
      )
      const block = promptBlocks[0]!
      expect(block.type).toBe('text')
      if (block.type === 'text') {
        expect(block.text).toContain('.copilot/skills/')
        expect(block.text).toContain('verifier-playwright')
        expect(block.text).toContain('verifier-api')
        expect(block.text).toContain('verifier-cli')
        expect(block.text).toContain('Next.js')
      }
    }
  })

  test('buildGithubActionWorkflowYaml, inspectGithubAppPrerequisites, installGithubAppCommand, and GithubAppSetupWizard work end-to-end', async () => {
    const reviewYaml = buildGithubActionWorkflowYaml({
      workflowType: 'review',
      secretName: 'CUSTOM_AI_KEY',
      nodeOrBun: 'node',
      branches: ['main', 'release'],
    })
    expect(reviewYaml).toContain('pull_request:')
    expect(reviewYaml).toContain('branches: [main, release]')
    expect(reviewYaml).toContain('actions/setup-node@v4')
    expect(reviewYaml).toContain('secrets.CUSTOM_AI_KEY')
    expect(reviewYaml).not.toContain('issues:\n    types: [opened, assigned]')

    const mentionYaml = buildGithubActionWorkflowYaml({
      workflowType: 'mention',
      nodeOrBun: 'bun',
    })
    expect(mentionYaml).toContain('oven-sh/setup-bun@v2')
    expect(mentionYaml).toContain('issue_comment:')
    expect(mentionYaml).not.toContain('types: [opened, synchronize, reopened]')

    // Prerequisite check against workspace
    mkdirSync(join(workDir, '.github', 'workflows'), { recursive: true })
    writeFileSync(
      join(workDir, '.github', 'workflows', 'ci.yml'),
      'name: CI\n',
      'utf8',
    )
    const mockGhPrereqExec = async (cmd: string, args: string[]) => {
      if (cmd === 'git') {
        return {
          exitCode: 0,
          stdout: 'git@github.com:acme/rocket-engine.git\n',
          stderr: '',
        }
      }
      if (cmd === 'gh' && args[0] === '--version') {
        return { exitCode: 0, stdout: 'gh version 2.65.0\n', stderr: '' }
      }
      if (cmd === 'gh' && args[0] === 'auth') {
        return { exitCode: 0, stdout: 'Logged in to github.com\n', stderr: '' }
      }
      return { exitCode: 1, stdout: '', stderr: '' }
    }
    const prereqs = await inspectGithubAppPrerequisites(
      workDir,
      mockGhPrereqExec,
    )
    setGithubAppExecOverrideForTests(mockGhPrereqExec)
    expect(prereqs).toEqual({
      gitRepo: 'acme/rocket-engine',
      ghInstalled: true,
      ghAuthenticated: true,
      existingWorkflows: ['ci.yml'],
      hasDefaultWorkflow: false,
    })

    // Backwards-compatible scaffoldGithubActionWorkflow + enhanced CLI flags
    const defaultWritten = await scaffoldGithubActionWorkflow(workDir)
    expect(existsSync(defaultWritten)).toBe(true)

    if (installGithubAppCommand.type === 'local') {
      const mod = await installGithubAppCommand.load()
      const ctx = makeDummyToolUseContext()

      const checkRes = await mod.call('--check --repo acme/rocket-engine', ctx)
      expect(checkRes.type).toBe('text')
      if (checkRes.type === 'text') {
        expect(checkRes.value).toContain('Repository: acme/rocket-engine')
        expect(checkRes.value).toContain('Default workflow (.github/workflows/copilot.yml): present')
      }

      const writeRes = await mod.call(
        '--write-workflow --workflow-type review --secret MY_ORG_KEY --repo acme/rocket-engine',
        ctx,
      )
      expect(writeRes.type).toBe('text')
      if (writeRes.type === 'text') {
        expect(writeRes.value).toContain('mode: review')
        expect(writeRes.value).toContain('secret: MY_ORG_KEY')
      }
      const updatedYaml = readFileSync(defaultWritten, 'utf8')
      expect(updatedYaml).toContain('secrets.MY_ORG_KEY')
    }

    // Interactive Ink <GithubAppSetupWizard /> multi-step completion
    const wizardDir = join(workDir, 'wizard-repo')
    mkdirSync(wizardDir, { recursive: true })
    const { stdout, stdin } = createTestStreams()
    let wizardSummary = ''

    const inst = render(
      <TestUiProviders>
        <GithubAppSetupWizard
          cwd={wizardDir}
          initialPrerequisites={prereqs}
          defaultSecretName="WIZARD_SECRET"
          onDone={summary => {
            wizardSummary = summary
          }}
          onCancel={() => {}}
        />
      </TestUiProviders>,
      { stdout, stdin },
    )
    inst.flush()
    const step1Screen = inst.ink.getPlainScreenLines().join('\n')
    expect(step1Screen).toContain('acme/rocket-engine')
    expect(step1Screen).toContain('Step 1/3: Select Workflow Trigger Mode')

    // Step 1 -> accept default 'full'
    stdin.write('\r')
    await new Promise(r => setTimeout(r, 15))
    inst.flush()
    expect(inst.ink.getPlainScreenLines().join('\n')).toContain(
      'Step 2/3: Select Actions Runtime',
    )

    // Step 2 -> accept default 'bun'
    stdin.write('\r')
    await new Promise(r => setTimeout(r, 15))
    inst.flush()
    expect(inst.ink.getPlainScreenLines().join('\n')).toContain(
      'Step 3/3: Write .github/workflows/copilot.yml',
    )

    // Step 3 -> confirm write
    stdin.write('\r')
    await new Promise(r => setTimeout(r, 40))
    inst.flush()
    expect(wizardSummary).toContain('WIZARD_SECRET')
    expect(
      existsSync(join(wizardDir, '.github', 'workflows', 'copilot.yml')),
    ).toBe(true)
    inst.unmount()
  })

  test('/ide subcommands, <IdePicker />, useIdeSelection, formatIdeSelectionAttachment, and useDiffInIde integrate over real WebSocket bridge', async () => {
    const receivedDiffCalls: Array<Record<string, unknown>> = []
    let activeServerSocket: import('ws').WebSocket | null = null

    const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' })
    const wsPort = await new Promise<number>(resolve => {
      wss.on('listening', () => resolve((wss.address() as AddressInfo).port))
    })
    wss.on('connection', ws => {
      activeServerSocket = ws
      ws.on('message', raw => {
        const msg = JSON.parse(raw.toString('utf8')) as {
          id?: number
          method?: string
          params?: Record<string, unknown>
        }
        if (msg.method === 'openDiff' && typeof msg.id === 'number') {
          receivedDiffCalls.push(msg.params ?? {})
          ws.send(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { ok: true } }))
        } else if (msg.method === 'closeAllDiffTabs' && typeof msg.id === 'number') {
          ws.send(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { closed: 1 } }))
        }
      })
    })
    cleanups.push(
      () =>
        new Promise<void>(resolve => {
          wss.close(() => resolve())
        }),
    )

    // Write IDE lockfile into isolated CLAUDE_CONFIG_DIR/ide/<port>.lock
    const ideLockDir = join(configDir, 'ide')
    mkdirSync(ideLockDir, { recursive: true })
    writeFileSync(
      join(ideLockDir, `${wsPort}.lock`),
      JSON.stringify({
        ideName: 'VS Code Insiders',
        workspaceFolders: [workDir],
        authToken: 'tok_ide_test',
        pid: process.pid,
      }),
      'utf8',
    )

    expect(ideCommand.type).toBe('local')
    if (ideCommand.type === 'local') {
      const mod = await ideCommand.load()
      const ctx = makeDummyToolUseContext()

      const listBefore = await mod.call('list', ctx)
      expect(listBefore.type === 'text' && listBefore.value).toContain(
        `VS Code Insiders (port ${wsPort}`,
      )

      const statusDisconnected = await mod.call('status', ctx)
      expect(
        statusDisconnected.type === 'text' && statusDisconnected.value,
      ).toContain('IDE bridge status: disconnected (1 workspace instance available)')

      const connectRes = await mod.call(`connect ${wsPort}`, ctx)
      expect(connectRes.type === 'text' && connectRes.value).toContain(
        `Connected to VS Code Insiders on port ${wsPort}`,
      )
      expect(getActiveIdeConnection()?.info.port).toBe(wsPort)

      // Push live selection_changed notification from IDE WebSocket server
      activeServerSocket!.send(
        JSON.stringify({
          jsonrpc: '2.0',
          method: 'selection_changed',
          params: {
            filePath: 'src/engine.ts',
            text: 'export function runLoop() {\n  return true\n}',
            startLine: 10,
            endLine: 12,
          },
        }),
      )
      await new Promise(r => setTimeout(r, 25))

      const statusConnected = await mod.call('status', ctx)
      expect(
        statusConnected.type === 'text' && statusConnected.value,
      ).toContain('IDE bridge status: connected')
      expect(
        statusConnected.type === 'text' && statusConnected.value,
      ).toContain('Active editor: src/engine.ts:10-12')

      // Verify formatIdeSelectionAttachment + useIdeSelection + useDiffInIde inside Ink harness
      const attachment = formatIdeSelectionAttachment({
        filePath: 'src/engine.ts',
        text: 'const ready = true',
        startLine: 42,
        endLine: 45,
      })
      expect(attachment).toBe(
        '<ide_selection file="src/engine.ts" lines="42-45">\nconst ready = true\n</ide_selection>',
      )

      const activeClient: IdeBridgeClient | null =
        getActiveIdeConnection()?.client ?? null
      let capturedSelectionHook!: ReturnType<typeof useIdeSelection>
      let capturedDiffHook!: ReturnType<typeof useDiffInIde>

      function IdeHooksHarness({ client }: { client: IdeBridgeClient | null }) {
        capturedSelectionHook = useIdeSelection()
        capturedDiffHook = useDiffInIde(client)
        return null
      }

      const { stdout, stdin } = createTestStreams()
      const hookInst = render(
        <TestUiProviders>
          <IdeHooksHarness client={activeClient} />
        </TestUiProviders>,
        { stdout, stdin },
      )
      hookInst.flush()

      expect(capturedSelectionHook.filePath).toBe('src/engine.ts')
      expect(capturedSelectionHook.lineRange).toEqual({
        startLine: 10,
        endLine: 12,
      })
      expect(capturedSelectionHook.formattedAttachment).toContain(
        'lines="10-12"',
      )
      expect(capturedDiffHook.isConnected).toBe(true)

      const diffOpened = await capturedDiffHook(
        'src/engine.ts',
        'export function runLoop() {\n  return 42\n}\n',
      )
      expect(diffOpened).toBe(true)
      expect(receivedDiffCalls.length).toBe(1)
      expect(receivedDiffCalls[0]?.['new_file_path']).toBe('src/engine.ts')

      // Test live selection update via bus
      publishIdeSelection({
        filePath: 'src/next.ts',
        text: 'let count = 0',
        startLine: 5,
        endLine: 5,
      })
      await new Promise(r => setTimeout(r, 15))
      hookInst.flush()
      expect(capturedSelectionHook.filePath).toBe('src/next.ts')
      expect(capturedSelectionHook.lineRange).toEqual({
        startLine: 5,
        endLine: 5,
      })
      hookInst.unmount()

      // Disconnect via `/ide disconnect` and verify useDiffInIde returns false safely without throwing
      const disconnectRes = await mod.call('disconnect', ctx)
      expect(disconnectRes.type === 'text' && disconnectRes.value).toContain(
        `Disconnected from VS Code Insiders (port ${wsPort})`,
      )
      expect(getActiveIdeConnection()).toBeNull()

      const { stdout: out2, stdin: in2 } = createTestStreams()
      const hookInst2 = render(
        <TestUiProviders>
          <IdeHooksHarness client={null} />
        </TestUiProviders>,
        { stdout: out2, stdin: in2 },
      )
      hookInst2.flush()
      expect(capturedDiffHook.isConnected).toBe(false)
      expect(await capturedDiffHook('src/engine.ts', 'noop')).toBe(false)
      await new Promise(r => setTimeout(r, 15))
      hookInst2.flush()
      expect(capturedDiffHook.lastError).toContain('not connected')
      hookInst2.unmount()
    }

    // Verify <IdePicker /> renders discovered instances, connection badge, and Connect action
    const { stdout: pickerOut, stdin: pickerIn } = createTestStreams()
    const pickerState: { connectedPort: number | null } = {
      connectedPort: null,
    }

    const pickerInst = render(
      <TestUiProviders>
        <IdePicker
          instances={[
            {
              name: 'VS Code Insiders',
              port: wsPort,
              workspaceFolders: [workDir],
              url: `ws://127.0.0.1:${wsPort}`,
            },
          ]}
          connectedPort={wsPort}
          onConnect={inst => {
            pickerState.connectedPort = inst.port
            return true
          }}
          onCancel={() => {}}
        />
      </TestUiProviders>,
      { stdout: pickerOut, stdin: pickerIn },
    )
    pickerInst.flush()
    const pickerScreen = pickerInst.ink.getPlainScreenLines().join('\n')
    expect(pickerScreen).toContain('[Connected]')
    expect(pickerScreen).toContain('VS Code Insiders')
    expect(pickerScreen).toContain(`port ${wsPort}`)

    pickerIn.write('\r')
    await new Promise(r => setTimeout(r, 20))
    pickerInst.flush()
    expect(pickerState.connectedPort).toBe(wsPort)
    pickerInst.unmount()
  })

  test('forkConversationSession creates a real distinct JSONL transcript file compatible with session_storage and switches active session', async () => {
    const parentId = getSessionId()
    const messages: Message[] = [
      makeUserMsg(
        '11111111-1111-4111-8111-111111111111',
        'Design a modular plugin loader',
      ),
      makeAssistantMsg(
        '22222222-2222-4222-8222-222222222222',
        'Here is the modular plugin loader architecture.',
      ),
    ]

    // 1. Fork without switching first to verify switchToFork: false preserves parent sessionId
    const backgroundFork = await forkConversationSession({
      messages,
      branchName: 'plugin-loader-alt',
      switchToFork: false,
    })
    expect(backgroundFork.branchSessionId).not.toBe(parentId)
    expect(backgroundFork.parentSessionId).toBe(parentId)
    expect(getSessionId()).toBe(parentId)
    expect(backgroundFork.transcriptPath).not.toBeNull()
    expect(existsSync(backgroundFork.transcriptPath!)).toBe(true)

    // 2. Fork with default switchToFork: true
    const activeFork = await forkConversationSession({
      messages,
      branchName: 'plugin-loader-v2',
    })
    expect(activeFork.branchSessionId).not.toBe(parentId)
    expect(activeFork.branchSessionId).not.toBe(backgroundFork.branchSessionId)
    expect(activeFork.parentSessionId).toBe(parentId)
    expect(activeFork.branchTitle).toBe('plugin-loader-v2')
    expect(activeFork.messageCount).toBe(2)
    expect(String(getSessionId())).toBe(activeFork.branchSessionId)
    expect(activeFork.transcriptPath).not.toBeNull()
    expect(existsSync(activeFork.transcriptPath!)).toBe(true)

    // Verify JSONL lineage metadata & compatibility with session_storage loaders
    const rawJsonl = readFileSync(activeFork.transcriptPath!, 'utf8')
    expect(rawJsonl).toContain(`"parentSessionId":"${parentId}"`)
    expect(rawJsonl).toContain('"customTitle":"plugin-loader-v2"')

    const loadedFull = await getLastSessionLog(activeFork.branchSessionId, workDir)
    expect(loadedFull).not.toBeNull()
    expect(loadedFull?.customTitle).toBe('plugin-loader-v2')
    expect(loadedFull?.messages.length).toBe(2)

    const projectLogs = await loadMessageLogs(workDir)
    const titles = projectLogs.map(l => l.customTitle)
    expect(titles).toContain('plugin-loader-v2')
    expect(titles).toContain('plugin-loader-alt')
  })

  test('answerSideQuestion answers via live queryFn and offline fallback without mutating conversation messages', async () => {
    expect(parseSideQuestion('   ')).toBeNull()
    expect(parseSideQuestion('  what does flushGate do? ')).toEqual({
      question: 'what does flushGate do?',
      ephemeral: true,
    })
    expect(formatSideQuestionResponse('why?', 'Because of caching.')).toBe(
      '[btw] Q: why?\nBecause of caching.',
    )

    const originalMessages: Message[] = [
      makeUserMsg(
        '33333333-3333-4333-8333-333333333333',
        'Refactor src/bridge/flush_gate.ts to queue frames during reconnect',
      ),
      makeAssistantMsg(
        '44444444-4444-4444-8444-444444444444',
        'Updated FlushGate to buffer outbound frames until handshake completes.',
        [
          {
            id: 'tu_edit_fg',
            name: 'Edit',
            input: {
              file_path: 'src/bridge/flush_gate.ts',
              old_string: 'const a = 1',
              new_string: 'const a = 2',
            },
          },
        ],
      ),
    ]
    const snapshotBefore = JSON.stringify(originalMessages)

    // 1. Live queryFn path
    let capturedContext = ''
    let capturedModel = ''
    const liveRes = await answerSideQuestion({
      question: 'Is FlushGate FIFO?',
      messages: originalMessages,
      model: 'claude-haiku-4-5',
      queryFn: async (_prompt, contextText, model) => {
        capturedContext = contextText
        capturedModel = model
        return 'Yes, FlushGate drains queued items in strict FIFO order.'
      },
    })
    expect(liveRes.fromLiveModel).toBe(true)
    expect(liveRes.question).toBe('Is FlushGate FIFO?')
    expect(liveRes.answer).toBe(
      'Yes, FlushGate drains queued items in strict FIFO order.',
    )
    expect(capturedModel).toBe('claude-haiku-4-5')
    expect(capturedContext).toContain('FlushGate')
    expect(JSON.stringify(originalMessages)).toBe(snapshotBefore)

    // 2. Offline / unauthenticated fallback path
    const prevOffline = process.env.COPILOT_CLI_OFFLINE
    process.env.COPILOT_CLI_OFFLINE = '1'
    try {
      const offlineRes = await answerSideQuestion({
        question: 'Which tools ran recently?',
        messages: originalMessages,
      })
      expect(offlineRes.fromLiveModel).toBe(false)
      expect(offlineRes.answer).toContain('1 user turn, 1 assistant turn')
      expect(offlineRes.answer).toContain('Edit')
      expect(JSON.stringify(originalMessages)).toBe(snapshotBefore)
    } finally {
      if (prevOffline === undefined) {
        delete process.env.COPILOT_CLI_OFFLINE
      } else {
        process.env.COPILOT_CLI_OFFLINE = prevOffline
      }
    }
  })

  test('analyzeSessionsInsights, renderInsightsHtmlReport (XSS-safe), and insightsCommand aggregate multi-session analytics', async () => {
    const now = new Date()
    const recentIso = new Date(now.getTime() - 2 * 3600_000).toISOString()
    const oldIso = new Date(now.getTime() - 30 * 86_400_000).toISOString()

    const currentMessages: Message[] = [
      makeUserMsg(
        '55555555-5555-4555-8555-555555555555',
        'Implement analytics report generator',
        recentIso,
      ),
      makeAssistantMsg(
        '66666666-6666-4666-8666-666666666666',
        'Created analyzer and edited dashboard styles.',
        [
          {
            id: 'tu_1',
            name: 'Edit',
            input: {
              file_path: 'src/dashboard/<script>alert(1)</script>.ts',
              old_string: 'const theme = "light"\n',
              new_string: 'const theme = "dark"\nconst responsive = true\n',
            },
          },
          {
            id: 'tu_2',
            name: 'Write',
            input: {
              file_path: 'src/report.ts',
              content: 'export const version = 1\nexport const ok = true\n',
            },
          },
          {
            id: 'tu_3',
            name: 'Edit',
            input: {
              file_path: 'src/report.ts',
              old_string: 'export const version = 1\n',
              new_string: 'export const version = 2\n',
            },
          },
        ],
        recentIso,
      ),
    ]

    const savedRecentLog: LogOption = {
      date: recentIso,
      created: new Date(recentIso),
      modified: new Date(recentIso),
      value: 1,
      firstPrompt: 'Run test suite',
      messageCount: 2,
      isSidechain: false,
      sessionId: '77777777-7777-4777-8777-777777777777',
      messages: [
        {
          ...makeUserMsg(
            '88888888-8888-4888-8888-888888888888',
            'Run test suite',
            recentIso,
          ),
          cwd: workDir,
          userType: 'external',
          sessionId: '77777777-7777-4777-8777-777777777777',
          version: '0.0.1',
        },
        {
          ...makeAssistantMsg(
            '99999999-9999-4999-8999-999999999999',
            'Tests passed.',
            [
              {
                id: 'tu_bash_1',
                name: 'Bash"><img src=x onerror=alert(2)>',
                input: { command: 'bun test' },
              },
            ],
            recentIso,
          ),
          cwd: workDir,
          userType: 'external',
          sessionId: '77777777-7777-4777-8777-777777777777',
          version: '0.0.1',
        },
      ],
    }

    const savedOldLog: LogOption = {
      date: oldIso,
      created: new Date(oldIso),
      modified: new Date(oldIso),
      value: 2,
      firstPrompt: 'Ancient session outside 7d window',
      messageCount: 1,
      isSidechain: false,
      sessionId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      messages: [],
    }

    const report7d = analyzeSessionsInsights({
      currentMessages,
      savedLogs: [savedRecentLog, savedOldLog],
      days: 7,
    })

    expect(report7d.windowDays).toBe(7)
    expect(report7d.totalSessions).toBe(2)
    expect(report7d.totalUserPrompts).toBe(2)
    expect(report7d.totalAssistantTurns).toBe(2)
    expect(report7d.totalToolCalls).toBe(4)
    expect(report7d.toolFrequency[0]?.toolName).toBe('Edit')
    expect(report7d.toolFrequency[0]?.count).toBe(2)
    expect(report7d.linesAdded).toBeGreaterThanOrEqual(5)
    expect(report7d.linesRemoved).toBeGreaterThanOrEqual(2)
    expect(report7d.estimatedTotalTokens).toBeGreaterThan(2000)
    expect(report7d.estimatedCostUsd).toBeGreaterThan(0)
    expect(report7d.topEditedFiles[0]?.filePath).toBe('src/report.ts')
    expect(report7d.topEditedFiles[0]?.editCount).toBe(2)
    expect(report7d.hourlyActivity.length).toBe(24)
    expect(report7d.hourlyActivity.reduce((a, b) => a + b, 0)).toBe(4)

    const textSummary = renderInsightsTextSummary(report7d)
    expect(textSummary).toContain('Sessions Analyzed : 2')
    expect(textSummary).toContain('Tool Call Frequency')
    expect(textSummary).toContain('src/report.ts')
    expect(textSummary).toContain('24-Hour Activity Distribution')

    const html = renderInsightsHtmlReport(report7d)
    expect(html).toContain('<!DOCTYPE html>')
    expect(html).toContain('<svg')
    expect(html).toContain('24-Hour Activity Heatmap')
    // Verify strict XSS escaping on malicious file paths and tool names
    expect(html).not.toContain('<script>alert(1)</script>')
    expect(html).not.toContain('<img src=x onerror=alert(2)>')
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(html).toContain('&quot;&gt;&lt;img src=x onerror=alert(2)&gt;')

    // Verify insightsCommand flags (--days, --json, --html)
    expect(
      parseInsightsCommandArgs('--days 14 --html reports/out.html'),
    ).toEqual({
      json: false,
      days: 14,
      htmlOutputPath: 'reports/out.html',
    })

    if (insightsCommand.type === 'local') {
      const mod = await insightsCommand.load()
      const ctx = Object.assign(makeDummyToolUseContext(currentMessages), {
        getSavedLogs: () => [savedRecentLog, savedOldLog],
      })

      const jsonRes = await mod.call('--days 7 --json', ctx)
      expect(jsonRes.type).toBe('text')
      if (jsonRes.type === 'text') {
        const parsedJson = JSON.parse(jsonRes.value) as {
          totalSessions: number
          totalToolCalls: number
        }
        expect(parsedJson.totalSessions).toBe(2)
        expect(parsedJson.totalToolCalls).toBe(4)
      }

      const htmlOutRel = 'analytics/team-insights.html'
      const htmlRes = await mod.call(`--days 7 --html ${htmlOutRel}`, ctx)
      const expectedHtmlPath = join(workDir, 'analytics', 'team-insights.html')
      expect(existsSync(expectedHtmlPath)).toBe(true)
      expect(htmlRes.type === 'text' && htmlRes.value).toContain(
        expectedHtmlPath,
      )
      expect(readFileSync(expectedHtmlPath, 'utf8')).toContain(
        'Copilot CLI — Session Insights Report',
      )
    }
  })
})
