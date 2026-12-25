import type { LlmMockClient as Anthropic } from '../../src/types/llm_ir.js'
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import React from 'react'
import { PassThrough } from 'stream'
import {
  resetStateForTests,
  setCwdState,
  setOriginalCwd,
} from '../../src/bootstrap/state.js'
import { advisorCommand } from '../../src/commands/advisor/index.js'
import { App } from '../../src/components/app.js'
import { AdvisorMessageView } from '../../src/components/messages/advisor_message_view.js'
import { SedEditPermissionDialog, simulateSedEditContent } from '../../src/components/permissions/sed_edit_permission_dialog.js'
import type {
  InteractivePermissionRequest,
  PermissionDialogResolution,
} from '../../src/components/permissions/types.js'
import { WorkerPendingPermission } from '../../src/components/permissions/worker_pending_permission.js'
import {
  CoordinatorPermissionQueue,
  createCoordinatorPermissionHandler,
} from '../../src/hooks/tool_permission/handlers/coordinator_handler.js'
import { handleInteractivePermissionRequest } from '../../src/hooks/tool_permission/handlers/interactive_handler.js'
import { createSwarmWorkerPermissionHandler } from '../../src/hooks/tool_permission/handlers/swarm_worker_handler.js'
import { render } from '../../src/ink/root.js'
import {
  type AppState,
  createAppStateStore,
} from '../../src/state/app_state_store.js'
import { asAnyTool, type ToolUseContext } from '../../src/tool.js'
import { isReadOnlyBashCommandAsync } from '../../src/tools/bash_tool/read_only_validation.js'
import { FileReadTool } from '../../src/tools/file_read_tool/file_read_tool.js'
import { FileWriteTool } from '../../src/tools/file_write_tool/file_write_tool.js'
import { GlobTool } from '../../src/tools/glob_tool/glob_tool.js'
import {
  isReplModeEnabled,
  REPL_ONLY_TOOLS,
  REPL_TOOL_NAME,
} from '../../src/tools/repl_tool/constants.js'
import { REPLTool } from '../../src/tools/repl_tool/repl_tool.js'
import { SleepTool } from '../../src/tools/sleep_tool/sleep_tool.js'
import { TestingPermissionTool } from '../../src/tools/testing/testing_permission_tool.js'
import type { LocalJsxCommandContext } from '../../src/types/command.js'
import type { ToolPermissionContext } from '../../src/types/permissions.js'
import { consultAdvisor, isValidAdvisorModel } from '../../src/utilities/advisor.js'
import { getClaudeConfigHomeDir } from '../../src/utilities/env_utils.js'
import { createFileStateCache } from '../../src/utilities/query_helpers.js'
import { resetSettingsCache } from '../../src/utilities/settings/settings_cache.js'
import { isSimpleReadOnlyCommand } from '../../src/utilities/shell/read_only_command_validation.js'
import { createContentReplacementState } from '../../src/utilities/tool_result_storage.js'

function createStreams(columns = 92, rows = 32) {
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

function makeToolContext(
  permOverrides: Partial<ToolPermissionContext> = {},
  extraTools = [
    asAnyTool(FileReadTool),
    asAnyTool(FileWriteTool),
    asAnyTool(GlobTool),
    asAnyTool(TestingPermissionTool),
  ],
): { context: ToolUseContext; store: ReturnType<typeof createAppStateStore> } {
  const baseStore = createAppStateStore()
  const initial = baseStore.getState()
  const store = createAppStateStore({
    toolPermissionContext: {
      ...initial.toolPermissionContext,
      ...permOverrides,
    },
  })

  const context: ToolUseContext = {
    abortController: new AbortController(),
    messages: [],
    getAppState: () => store.getState(),
    setAppState: store.setState,
    readFileState: createFileStateCache(),
    contentReplacementState: createContentReplacementState(),
    options: {
      tools: extraTools,
      isNonInteractiveSession: false,
    },
  }
  return { context, store }
}

function makeMockAdvisorClientFactory(replyText: string) {
  const calls: Array<Record<string, unknown>> = []
  const factory = async (): Promise<Anthropic> =>
    ({
      beta: {
        messages: {
          create: (body: Record<string, unknown>) => {
            calls.push(body)
            return {
              withResponse: async () => ({
                request_id: 'req-advisor-test',
                data: {
                  id: 'msg-advisor-1',
                  type: 'message',
                  role: 'assistant',
                  model: String(body.model ?? 'claude-opus-4-6'),
                  content: [{ type: 'text', text: replyText }],
                  stop_reason: 'end_turn',
                  stop_sequence: null,
                  usage: {
                    input_tokens: 42,
                    output_tokens: 24,
                    cache_read_input_tokens: 0,
                    cache_creation_input_tokens: 0,
                  },
                },
              }),
            }
          },
        },
      },
    }) as unknown as Anthropic

  return { factory, calls }
}

describe('Phase 13 — Runtime Tools (REPL, Sleep, TestingPermission), /advisor, Swarm Permission Handlers, Command Specs & Sed Dialog', () => {
  const savedConfigDir = process.env.COPILOT_CONFIG_DIR
  const savedReplMode = process.env.COPILOT_CLI_REPL_MODE
  const savedTestingTools = process.env.COPILOT_CLI_TESTING_TOOLS
  const savedNodeEnv = process.env.NODE_ENV

  let tempRoot: string
  let workDir: string
  let configDir: string

  beforeEach(() => {
    resetStateForTests()
    resetSettingsCache()
    tempRoot = mkdtempSync(join(tmpdir(), 'copilot-p13-ws2-'))
    workDir = join(tempRoot, 'workspace')
    configDir = join(tempRoot, 'config')
    mkdirSync(workDir, { recursive: true })
    mkdirSync(configDir, { recursive: true })

    process.env.COPILOT_CONFIG_DIR = configDir
    getClaudeConfigHomeDir.cache.clear?.()
    setOriginalCwd(workDir)
    setCwdState(workDir)
  })

  afterEach(() => {
    if (savedConfigDir === undefined) {
      delete process.env.COPILOT_CONFIG_DIR
    } else {
      process.env.COPILOT_CONFIG_DIR = savedConfigDir
    }
    if (savedReplMode === undefined) {
      delete process.env.COPILOT_CLI_REPL_MODE
    } else {
      process.env.COPILOT_CLI_REPL_MODE = savedReplMode
    }
    if (savedTestingTools === undefined) {
      delete process.env.COPILOT_CLI_TESTING_TOOLS
    } else {
      process.env.COPILOT_CLI_TESTING_TOOLS = savedTestingTools
    }
    process.env.NODE_ENV = savedNodeEnv
    getClaudeConfigHomeDir.cache.clear?.()
    resetSettingsCache()
    resetStateForTests()
    rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  test('REPLTool executes isolated async JS with controlled helpers, enforces tool permissions, and aborts cleanly', async () => {
    expect(REPL_TOOL_NAME).toBe('REPL')
    expect(REPL_ONLY_TOOLS.has('FileRead')).toBe(true)
    expect(REPL_ONLY_TOOLS.has('Bash')).toBe(true)

    delete process.env.COPILOT_CLI_REPL_MODE
    expect(isReplModeEnabled()).toBe(false)
    expect(REPLTool.isEnabled()).toBe(false)

    process.env.COPILOT_CLI_REPL_MODE = '1'
    expect(isReplModeEnabled()).toBe(true)
    expect(REPLTool.isEnabled()).toBe(true)

    const samplePath = join(workDir, 'notes.txt')
    const outPath = join(workDir, 'generated.txt')
    writeFileSync(samplePath, 'alpha\nbeta\n', 'utf8')

    // 1. Allowed read + glob + write (in acceptEdits mode) + console.log capture + no ambient process/require
    const { context: allowCtx } = makeToolContext({ mode: 'acceptEdits' })
    const res = await REPLTool.call(
      {
        code: `
          console.log('hasProcess:', typeof process !== 'undefined')
          console.log('hasRequire:', typeof require !== 'undefined')
          const files = await listFiles('*.txt')
          print('found:', files.length)
          const text = await readFile(${JSON.stringify(samplePath)})
          await writeFile(${JSON.stringify(outPath)}, text.toUpperCase())
          return files.length
        `,
      },
      allowCtx,
      undefined,
      undefined,
    )

    expect(res.data.stdout).toContain('hasProcess: false')
    expect(res.data.stdout).toContain('hasRequire: false')
    expect(res.data.stdout).toContain('found: 1')
    expect(res.data.returnValue).toBe('1')
    expect(readFileSync(outPath, 'utf8')).toBe('ALPHA\nBETA')
    expect(res.data.toolCalls.every(tc => tc.allowed)).toBe(true)

    // 2. Permission enforcement: default mode blocks unapproved FileWrite & denied TestingPermissionTool
    const forbiddenPath = join(workDir, 'forbidden.txt')
    const { context: defaultCtx } = makeToolContext({ mode: 'default' })
    await expect(
      REPLTool.call(
        {
          code: `await writeFile(${JSON.stringify(forbiddenPath)}, 'bypass attempt')`,
        },
        defaultCtx,
        undefined,
        undefined,
      ),
    ).rejects.toThrow(/Permission denied/)
    expect(existsSync(forbiddenPath)).toBe(false)

    await expect(
      REPLTool.call(
        {
          code: `await runTool('TestingPermission', { behavior: 'deny', message: 'Blocked in REPL' })`,
        },
        defaultCtx,
        undefined,
        undefined,
      ),
    ).rejects.toThrow(/Blocked in REPL/)

    // 3. Explicit canUseTool hook denies even readFile when policy rejects
    await expect(
      REPLTool.call(
        {
          code: `await readFile(${JSON.stringify(samplePath)})`,
        },
        allowCtx,
        async () => ({
          behavior: 'deny' as const,
          message: 'Custom canUseTool rejection',
          decisionReason: { type: 'other' as const, reason: 'test' },
        }),
        undefined,
      ),
    ).rejects.toThrow(/Custom canUseTool rejection/)

    // 4. AbortSignal cancels long-running async snippet immediately
    const { context: abortCtx } = makeToolContext()
    const abortStart = Date.now()
    setTimeout(() => abortCtx.abortController.abort(), 30)
    await expect(
      REPLTool.call(
        {
          code: `await new Promise(resolve => setTimeout(resolve, 10000))`,
        },
        abortCtx,
        undefined,
        undefined,
      ),
    ).rejects.toThrow(/aborted/i)
    expect(Date.now() - abortStart).toBeLessThan(1500)
  })

  test('SleepTool sleeps asynchronously and wakes immediately on abort without leaking timers', async () => {
    expect(SleepTool.inputSchema.safeParse({ duration_seconds: 0.01 }).success).toBe(false)
    expect(SleepTool.inputSchema.safeParse({ duration_seconds: 4000 }).success).toBe(false)
    expect(SleepTool.inputSchema.safeParse({ duration_seconds: 0.1 }).success).toBe(true)

    const { context: normalCtx } = makeToolContext()
    const normalRes = await SleepTool.call(
      { duration_seconds: 0.1, reason: 'brief pause' },
      normalCtx,
      undefined,
      undefined,
    )
    expect(normalRes.data.interrupted).toBe(false)
    expect(normalRes.data.sleptMs).toBeGreaterThanOrEqual(70)
    expect(normalRes.data.reason).toBe('brief pause')

    const { context: interruptCtx } = makeToolContext()
    const start = Date.now()
    setTimeout(() => interruptCtx.abortController.abort(), 25)
    const interruptedRes = await SleepTool.call(
      { duration_seconds: 60, reason: 'wait for job' },
      interruptCtx,
      undefined,
      undefined,
    )
    expect(interruptedRes.data.interrupted).toBe(true)
    expect(Date.now() - start).toBeLessThan(1000)
    expect(interruptedRes.data.reason).toBe('wait for job')
  })

  test('TestingPermissionTool respects environment gating and returns deterministic allow/ask/deny results', async () => {
    expect(TestingPermissionTool.isEnabled()).toBe(true)

    process.env.NODE_ENV = 'production'
    delete process.env.COPILOT_CLI_TESTING_TOOLS
    expect(TestingPermissionTool.isEnabled()).toBe(false)

    process.env.COPILOT_CLI_TESTING_TOOLS = '1'
    expect(TestingPermissionTool.isEnabled()).toBe(true)

    const { context } = makeToolContext()
    const allowPerm = await TestingPermissionTool.checkPermissions(
      { behavior: 'allow', payload: 'ok' },
      context,
    )
    expect(allowPerm.behavior).toBe('allow')

    const askPerm = await TestingPermissionTool.checkPermissions(
      { behavior: 'ask', message: 'Confirm test action?' },
      context,
    )
    expect(askPerm.behavior).toBe('ask')
    if (askPerm.behavior === 'ask') {
      expect(askPerm.message).toBe('Confirm test action?')
    }

    const denyPerm = await TestingPermissionTool.checkPermissions(
      { behavior: 'deny', message: 'Explicitly denied' },
      context,
    )
    expect(denyPerm.behavior).toBe('deny')
    if (denyPerm.behavior === 'deny') {
      expect(denyPerm.message).toBe('Explicitly denied')
    }

    const callOut = await TestingPermissionTool.call(
      { behavior: 'allow', payload: 'echo-123' },
      context,
      undefined,
      undefined,
    )
    expect(callOut.data).toEqual({
      executed: true,
      behavior: 'allow',
      payload: 'echo-123',
    })
  })

  test('/advisor utility, slash command lifecycle, and AdvisorMessageView work end-to-end', async () => {
    expect(isValidAdvisorModel('opus')).toBe(true)
    expect(isValidAdvisorModel('claude-opus-4-6')).toBe(true)
    expect(isValidAdvisorModel('')).toBe(false)
    expect(isValidAdvisorModel('off')).toBe(false)
    expect(isValidAdvisorModel('bad model spaces')).toBe(false)

    const mock = makeMockAdvisorClientFactory(
      'Prefer an immutable state transition to avoid race conditions.',
    )
    const directAdvice = await consultAdvisor({
      advisorModel: 'claude-opus-4-6',
      question: 'Should we mutate state in place?',
      contextSummary: 'Refactoring store reducer.',
      clientFactoryOverride: mock.factory,
    })
    expect(directAdvice.model).toContain('claude-opus-4-6')
    expect(directAdvice.advice).toContain('immutable state transition')
    expect(mock.calls.length).toBe(1)

    expect(advisorCommand.type).toBe('local')
    if (advisorCommand.type !== 'local') return
    const mod = await advisorCommand.load()

    const store = createAppStateStore()
    const cmdContext = {
      abortController: new AbortController(),
      messages: [],
      getAppState: () => store.getState(),
      setAppState: store.setState,
      setMessages: () => {},
      onChangeApiKey: () => {},
      options: {
        ideInstallationStatus: null,
        theme: 'dark',
        advisorClientFactoryOverride: mock.factory,
      },
    } as unknown as LocalJsxCommandContext

    // 1. Initially unconfigured
    const initialStatus = await mod.call('', cmdContext)
    expect(initialStatus.type === 'text' && initialStatus.value).toContain(
      'No advisor model configured',
    )

    // 2. Ask before setting advisor -> graceful hint
    const askWithoutModel = await mod.call('ask How does caching work?', cmdContext)
    expect(askWithoutModel.type === 'text' && askWithoutModel.value).toContain(
      'No advisor model is configured',
    )

    // 3. Configure advisor model
    const setRes = await mod.call('claude-opus-4-6', cmdContext)
    expect(setRes.type === 'text' && setRes.value).toContain('Advisor model set to')
    expect(store.getState().advisorModel).toContain('claude-opus-4-6')

    // 4. Status reflects active model
    const activeStatus = await mod.call('', cmdContext)
    expect(activeStatus.type === 'text' && activeStatus.value).toContain(
      'Active advisor model:',
    )

    // 5. Consult via `/advisor ask <question>`
    const askRes = await mod.call('ask Review our permission queue design', cmdContext)
    expect(askRes.type === 'text' && askRes.value).toContain(
      'immutable state transition',
    )

    // 6. Clean fallback error handling if API throws
    const failingCtx = {
      ...cmdContext,
      options: {
        ...cmdContext.options,
        advisorClientFactoryOverride: async () => {
          throw new Error('Synthetic network outage')
        },
      },
    } as unknown as LocalJsxCommandContext
    const errRes = await mod.call('ask Will this crash?', failingCtx)
    expect(errRes.type === 'text' && errRes.value).toContain(
      'Advisor consultation failed: Synthetic network outage',
    )

    // 7. `/advisor off` clears advisorModel
    const offRes = await mod.call('off', cmdContext)
    expect(offRes.type === 'text' && offRes.value).toContain('disabled')
    expect(store.getState().advisorModel).toBeUndefined()

    // 8. Render <AdvisorMessageView />
    const { stdout, stdin } = createStreams()
    const view = render(
      <App store={store}>
        <AdvisorMessageView
          model="claude-opus-4-6"
          question="Is nohup read-only?"
          advice="Never unless both stdout and stderr redirect to /dev/null."
        />
      </App>,
      { stdout, stdin },
    )
    view.flush()
    const screen = view.ink.getPlainScreenLines().join('\n')
    expect(screen).toContain('Advisor')
    expect(screen).toContain('claude-opus-4-6')
    expect(screen).toContain('Never unless both stdout and stderr redirect to /dev/null.')
    view.unmount()
  })

  test('Interactive, Coordinator, and Swarm Worker permission handlers + WorkerPendingPermission enforce fail-closed delegation', async () => {
    const { context, store } = makeToolContext()

    // 1. handleInteractivePermissionRequest tracks denials and resets consecutive count on approval
    let queuedReq: InteractivePermissionRequest | null = null
    const denyPromise = handleInteractivePermissionRequest({
      tool: asAnyTool(TestingPermissionTool),
      input: { behavior: 'ask' },
      askDecision: { behavior: 'ask', message: 'Allow test?' },
      toolUseId: 'tu-int-1',
      context,
      enqueueRequest: req => {
        queuedReq = req
      },
    })
    expect(queuedReq).not.toBeNull()
    queuedReq!.resolve({ behavior: 'deny', message: 'No thanks' } satisfies PermissionDialogResolution)
    const deniedOut = await denyPromise
    expect(deniedOut.behavior).toBe('deny')
    expect(store.getState().denialTracking?.consecutiveDenials).toBe(1)
    expect(store.getState().denialTracking?.totalDenials).toBe(1)

    const allowPromise = handleInteractivePermissionRequest({
      tool: asAnyTool(TestingPermissionTool),
      input: { behavior: 'ask' },
      askDecision: { behavior: 'ask', message: 'Allow test now?' },
      toolUseId: 'tu-int-2',
      context,
      enqueueRequest: req => {
        queuedReq = req
      },
    })
    queuedReq!.resolve({ behavior: 'allow' })
    const allowedOut = await allowPromise
    expect(allowedOut.behavior).toBe('allow')
    expect(store.getState().denialTracking?.consecutiveDenials).toBe(0)
    expect(store.getState().denialTracking?.totalDenials).toBe(1)

    // 2. CoordinatorPermissionQueue + createCoordinatorPermissionHandler sync AppState & resolve
    const coordQueue = new CoordinatorPermissionQueue({
      getAppState: () => store.getState(),
      setAppState: store.setState,
    })
    const coordCanUse = createCoordinatorPermissionHandler({
      queue: coordQueue,
      workerId: 'worker-alpha',
      workerName: 'alpha',
      workerColor: 'green',
    })

    const workerToolPromise = coordCanUse(
      asAnyTool(TestingPermissionTool),
      { behavior: 'ask', message: 'Run migration' },
      { ...context, options: { ...context.options, isNonInteractiveSession: true } },
      undefined,
      'tu-coord-1',
    )

    await new Promise(r => setTimeout(r, 15))
    expect(coordQueue.size()).toBe(1)
    expect(store.getState().pendingWorkerRequest?.toolName).toBe('TestingPermission')
    expect(store.getState().workerSandboxPermissions.queue.length).toBe(1)
    expect(store.getState().workerSandboxPermissions.queue[0]?.workerName).toBe('alpha')

    const currentItem = coordQueue.getCurrentItem()!
    expect(
      coordQueue.approve(currentItem.requestId, {
        updatedInput: { behavior: 'ask', payload: 'leader-approved' },
      }),
    ).toBe(true)

    const coordDecision = await workerToolPromise
    expect(coordDecision.behavior).toBe('allow')
    if (coordDecision.behavior === 'allow') {
      expect(coordDecision.updatedInput?.payload).toBe('leader-approved')
    }
    expect(store.getState().pendingWorkerRequest).toBeNull()
    expect(store.getState().workerSandboxPermissions.queue.length).toBe(0)

    // Sandbox host queue approval & denial
    const sandboxPromise = coordQueue.enqueueSandboxRequest({
      workerId: 'worker-beta',
      workerName: 'beta',
      host: 'api.github.com',
    })
    expect(store.getState().workerSandboxPermissions.queue[0]?.host).toBe(
      'api.github.com',
    )
    coordQueue.resolveCurrent(false, 'Host not permitted')
    expect(await sandboxPromise).toBe(false)

    // 3. createSwarmWorkerPermissionHandler approves via transport and fails closed on timeout
    const swarmApproveHandler = createSwarmWorkerPermissionHandler({
      workerId: 'w-1',
      workerName: 'scout',
      timeoutMs: 1000,
      sendRequestToLeader: async req => ({
        approved: true,
        updatedInput: { ...req.input, approvedBy: 'leader' },
      }),
    })
    const swarmApproved = await swarmApproveHandler(
      asAnyTool(TestingPermissionTool),
      { behavior: 'ask', message: 'Need leader approval' },
      { ...context, options: { ...context.options, isNonInteractiveSession: true } },
      undefined,
      'tu-swarm-1',
    )
    expect(swarmApproved.behavior).toBe('allow')

    const swarmTimeoutHandler = createSwarmWorkerPermissionHandler({
      workerId: 'w-2',
      workerName: 'builder',
      timeoutMs: 35,
      sendRequestToLeader: (_req, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('aborted')), {
            once: true,
          })
        }),
    })
    const swarmTimedOut = await swarmTimeoutHandler(
      asAnyTool(TestingPermissionTool),
      { behavior: 'ask', message: 'Will time out' },
      context,
      undefined,
      'tu-swarm-2',
    )
    expect(swarmTimedOut.behavior).toBe('deny')
    if (swarmTimedOut.behavior === 'deny') {
      expect(swarmTimedOut.message).toContain('timed out')
    }

    // 4. <WorkerPendingPermission /> renders card and responds to `y` / `n` keys
    let approvedCount = 0
    let deniedCount = 0
    const { stdout, stdin } = createStreams()
    const card = render(
      <App store={store as ReturnType<typeof createAppStateStore>}>
        <WorkerPendingPermission
          workerName="alpha"
          workerColor="cyan"
          toolName="Bash"
          host="registry.npmjs.org"
          description="Install packages"
          queueCount={2}
          onApprove={() => {
            approvedCount++
          }}
          onDeny={() => {
            deniedCount++
          }}
        />
      </App>,
      { stdout, stdin },
    )
    card.flush()
    const cardText = card.ink.getPlainScreenLines().join('\n')
    expect(cardText).toContain('[alpha]')
    expect(cardText).toContain('Bash (registry.npmjs.org)')
    expect(cardText).toContain('[y] Approve')
    expect(cardText).toContain('[n] Deny')

    stdin.write('y')
    card.flush()
    expect(approvedCount).toBe(1)

    stdin.write('n')
    card.flush()
    expect(deniedCount).toBe(1)
    card.unmount()
  })

  test('command_specs, isReadOnlyBashCommandAsync, and isSimpleReadOnlyCommand validate wrappers, linters, gh, and archives', async () => {
    const allowedReadOnlyCommands = [
      // Wrappers around read-only inner commands
      'time git status',
      'time -p ls -la',
      'timeout 15 rg TODO src/',
      'timeout --kill-after=5 30s git log -n 3',
      'nice -n 10 ls -la',
      'env',
      'env git status',
      // nohup ONLY when both stdout and stderr redirect to /dev/null
      'nohup git status >/dev/null 2>&1',
      'nohup ls -la &>/dev/null',
      'nohup ls -la >/dev/null 2>/dev/null',
      // alias listing
      'alias',
      'alias -p',
      'alias ll',
      // Static analysis & linters in check-only mode
      'pyright src/',
      'tsc --noEmit',
      'tsc -p tsconfig.json --noEmit',
      'biome check src/',
      'ruff check src/',
      // gh read-only commands
      'gh pr view 123',
      'gh pr list --limit 10',
      'gh pr diff 123',
      'gh pr checks 123',
      'gh pr status',
      'gh issue view 45',
      'gh issue list',
      'gh repo view',
      'gh status',
      'gh auth status',
      // Archive list-only
      'tar -tf bundle.tar',
      'tar -tvzf bundle.tar.gz',
      'tar --list -f bundle.tar',
      'unzip -l archive.zip',
    ]

    for (const cmd of allowedReadOnlyCommands) {
      expect(await isReadOnlyBashCommandAsync(cmd)).toBe(true)
    }

    const rejectedCommands = [
      // nohup writing nohup.out!
      'nohup ls -la',
      'nohup git status >/dev/null',
      'nohup git status 2>/dev/null',
      'nohup git status 2>&1 >/dev/null',
      'time nohup ls -la',
      // Wrapper mutations or dangerous inner commands
      'time -o timing.log ls',
      'timeout 10 rm -rf build',
      'nice rm file.txt',
      'env FOO=bar ls',
      'env -u PATH ls',
      'env -S "rm -rf tmp"',
      'env rm -rf tmp',
      'LD_PRELOAD=/tmp/evil.so ls',
      // alias definition
      "alias ll='ls -la'",
      'alias rm=echo',
      // Mutating linter/typechecker invocations
      'pyright --createstub requests',
      'tsc',
      'tsc --noEmit false',
      'tsc --noEmit --outDir dist',
      'biome check --write src/',
      'biome check --apply src/',
      'biome format --write src/',
      'ruff check --fix src/',
      'ruff check --unsafe-fixes src/',
      'ruff format src/',
      // gh mutating / sensitive / browser-opening invocations
      'gh pr create --fill',
      'gh pr merge 123',
      'gh pr view 123 --web',
      'gh issue create',
      'gh auth token',
      'gh api repos/owner/repo -X DELETE',
      // Archive extraction / creation / command execution
      'tar -xf bundle.tar',
      'tar -cf bundle.tar src/',
      'tar -tf bundle.tar --to-command=sh',
      'unzip archive.zip',
      'unzip -d out archive.zip',
    ]

    for (const cmd of rejectedCommands) {
      expect(await isReadOnlyBashCommandAsync(cmd)).toBe(false)
    }

    // Verify token-level shell helper upgrade as well
    expect(isSimpleReadOnlyCommand('tsc --noEmit')).toBe(true)
    expect(isSimpleReadOnlyCommand('gh pr list')).toBe(true)
    expect(isSimpleReadOnlyCommand('tar -tf app.tar')).toBe(true)
    expect(isSimpleReadOnlyCommand('unzip -l app.zip')).toBe(true)
    expect(isSimpleReadOnlyCommand('nohup ls')).toBe(false)
    expect(isSimpleReadOnlyCommand('ruff check --fix')).toBe(false)
    expect(isSimpleReadOnlyCommand('env FOO=1 ls')).toBe(false)
  })

  test('SedEditPermissionDialog parses sed -i, previews target files & simulated line diff, and resolves Approve / Always Allow / Reject', () => {
    const targetFile = join(workDir, 'config.ts')
    writeFileSync(
      targetFile,
      'export const PORT = 3000\nexport const HOST = "localhost"\n',
      'utf8',
    )

    expect(
      simulateSedEditContent('line1\nPORT = 3000\n', ['s/3000/8080/g']),
    ).toBe('line1\nPORT = 8080\n')

    const store = createAppStateStore()
    const { context } = makeToolContext()
    let resolved: PermissionDialogResolution | null = null

    const req: InteractivePermissionRequest = {
      id: 'sed-req-1',
      tool: asAnyTool(TestingPermissionTool),
      toolName: 'Bash',
      input: {
        command: `sed -i 's/3000/8080/g' ${targetFile}`,
      },
      askDecision: {
        behavior: 'ask',
        message: 'Approve in-place sed edit',
      },
      toolUseId: 'tu-sed-1',
      context,
      resolve: r => {
        resolved = r
      },
    }

    const { stdout, stdin } = createStreams(96, 36)
    const dialog = render(
      <App store={store as ReturnType<typeof createAppStateStore>}>
        <SedEditPermissionDialog
          request={req}
          onResolve={r => {
            resolved = r
          }}
        />
      </App>,
      { stdout, stdin },
    )
    dialog.flush()

    const renderedText = dialog.ink.getPlainScreenLines().join('\n')
    expect(renderedText).toContain('Sed in-place edit approval')
    expect(renderedText).toContain('s/3000/8080/g')
    expect(renderedText).toContain('8080')
    expect(renderedText).toContain('Yes, approve sed edit')
    expect(renderedText).toContain('Yes, always allow Bash(sed:*)')
    expect(renderedText).toContain('No, reject sed edit')

    // Press Enter on default first option ("Yes, approve sed edit")
    stdin.write('\r')
    dialog.flush()
    expect((resolved as PermissionDialogResolution | null)?.behavior).toBe('allow')
    dialog.unmount()
  })
})
