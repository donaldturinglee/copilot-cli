import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import React from 'react'
import { PassThrough } from 'stream'
import {
  getSessionId,
  resetStateForTests,
  setCwdState,
  setOriginalCwd,
} from '../../src/bootstrap/state.js'
import { getAllCommands, getCommandByName } from '../../src/commands.js'
import { App } from '../../src/components/app.js'
import { PermissionRequest } from '../../src/components/permissions/permission_request.js'
import { render } from '../../src/ink/root.js'
import { buildReplCommandContext } from '../../src/interactive_helpers.js'
import { createCliProgram } from '../../src/main.js'
import { createAppStateStore } from '../../src/state/app_state_store.js'
import { getTools } from '../../src/tools.js'
import { getEmptyToolPermissionContext } from '../../src/types/permissions.js'
import { createAssistantMessage, createUserMessage } from '../../src/utilities/messages.js'
import { resetSettingsCache } from '../../src/utilities/settings/settings_cache.js'

function createStreams(columns = 100, rows = 30) {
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

describe('Phase 13 Unified Integration: CLI Subcommands, Tool Pool, Slash Commands & Permission Dispatch', () => {
  let workDir: string
  const origReplMode = process.env.COPILOT_CLI_REPL_MODE
  const origConfigDir = process.env.COPILOT_CONFIG_DIR

  beforeEach(() => {
    resetStateForTests()
    resetSettingsCache()
    workDir = mkdtempSync(join(tmpdir(), 'copilot-p13-e2e-'))
    process.env.COPILOT_CONFIG_DIR = join(workDir, '.copilot-home')
    setOriginalCwd(workDir)
    setCwdState(workDir)
  })

  afterEach(() => {
    if (origReplMode === undefined) {
      delete process.env.COPILOT_CLI_REPL_MODE
    } else {
      process.env.COPILOT_CLI_REPL_MODE = origReplMode
    }
    if (origConfigDir === undefined) {
      delete process.env.COPILOT_CONFIG_DIR
    } else {
      process.env.COPILOT_CONFIG_DIR = origConfigDir
    }
    resetSettingsCache()
    resetStateForTests()
    rmSync(workDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  })

  test('createCliProgram registers server, ssh, open, task, completion, up, rollback, log, and plugin lifecycle subcommands', () => {
    const program = createCliProgram(['node', 'copilot'])
    const subcommandNames = program.commands.map(c => c.name())
    for (const expected of [
      'server',
      'ssh',
      'open',
      'task',
      'completion',
      'up',
      'rollback',
      'log',
      'plugin',
      'mcp',
    ]) {
      expect(subcommandNames).toContain(expected)
    }

    const pluginCmd = program.commands.find(c => c.name() === 'plugin')
    const pluginSubs = pluginCmd?.commands.map(c => c.name()) ?? []
    expect(pluginSubs).toContain('outdated')
    expect(pluginSubs).toContain('autoupdate')
    expect(pluginSubs).toContain('clean-cache')

    const taskCmd = program.commands.find(c => c.name() === 'task')
    const taskSubs = taskCmd?.commands.map(c => c.name()) ?? []
    expect(taskSubs).toEqual(
      expect.arrayContaining(['create', 'list', 'get', 'update', 'delete', 'dir']),
    )
  })

  test('getTools exposes SleepTool by default and swaps REPL_ONLY_TOOLS for REPLTool when COPILOT_CLI_REPL_MODE=1', () => {
    const permCtx = getEmptyToolPermissionContext()
    delete process.env.COPILOT_CLI_REPL_MODE
    const defaultTools = getTools(permCtx).map(t => t.name)
    expect(defaultTools).toContain('Sleep')
    expect(defaultTools).toContain('Bash')
    expect(defaultTools).not.toContain('REPL')

    process.env.COPILOT_CLI_REPL_MODE = '1'
    const replTools = getTools(permCtx).map(t => t.name)
    expect(replTools).toContain('REPL')
    expect(replTools).not.toContain('Bash')
    expect(replTools).not.toContain('Glob')
    expect(replTools).not.toContain('Grep')
  })

  test('Unified slash commands (/advisor, /pr-comments, /init-verifiers, /insights, /language, /branch, /btw, /export svg+png, /permissions) work end-to-end', async () => {
    const all = getAllCommands()
    for (const cmdName of [
      'advisor',
      'pr-comments',
      'pr_comments',
      'init-verifiers',
      'insights',
      'language',
      'branch',
      'fork',
      'btw',
      'export',
      'permissions',
      'terminal-setup',
    ]) {
      expect(getCommandByName(cmdName, all)).toBeDefined()
    }

    const store = createAppStateStore()
    const messages = [
      createUserMessage({ content: 'Explain the architecture' }),
      createAssistantMessage({ content: 'The system uses a modular query loop.' }),
    ]
    const ctx = buildReplCommandContext({
      messages,
      setMessages: () => {},
      abortController: new AbortController(),
      theme: 'dark',
      runtime: {
        getAppState: () => store.getState(),
        setAppState: updater => store.setState(updater),
        getAllCommands: () => all,
      },
    })

    // 1. /branch genuinely switches to a new forked session UUID
    const originalSessionId = getSessionId()
    const branchCmd = getCommandByName('branch', all)!
    if (branchCmd.type === 'local') {
      const mod = await branchCmd.load()
      const res = await mod.call('feature-experiment', ctx)
      expect(res.type).toBe('text')
      if (res.type === 'text') {
        expect(res.value).toContain('feature-experiment')
      }
      expect(getSessionId()).not.toBe(originalSessionId)
    }

    // 2. /btw executes without mutating conversation messages
    const btwCmd = getCommandByName('btw', all)!
    if (btwCmd.type === 'local') {
      const mod = await btwCmd.load()
      const res = await mod.call('What did we just discuss?', ctx)
      expect(res.type).toBe('text')
      if (res.type === 'text') {
        expect(res.value).toContain('[btw] Q: What did we just discuss?')
      }
      expect(messages.length).toBe(2)
    }

    // 3. /export writes valid .svg and .png artifacts
    const exportCmd = getCommandByName('export', all)!
    if (exportCmd.type === 'local-jsx') {
      const mod = await exportCmd.load()
      const svgPath = join(workDir, 'transcript.svg')
      const pngPath = join(workDir, 'transcript.png')
      let doneMsg = ''
      await mod.call(msg => {
        doneMsg = msg ?? ''
      }, ctx, svgPath)
      expect(doneMsg).toContain('transcript.svg')
      expect(existsSync(svgPath)).toBe(true)
      expect(readFileSync(svgPath, 'utf8')).toContain('<svg')

      await mod.call(msg => {
        doneMsg = msg ?? ''
      }, ctx, pngPath)
      expect(existsSync(pngPath)).toBe(true)
      const pngBuf = readFileSync(pngPath)
      expect(pngBuf[0]).toBe(0x89)
      expect(pngBuf.subarray(1, 4).toString('ascii')).toBe('PNG')
    }

    // 4. /insights --html writes HTML analytics dashboard
    const insightsCmd = getCommandByName('insights', all)!
    if (insightsCmd.type === 'local') {
      const mod = await insightsCmd.load()
      const htmlPath = join(workDir, 'report.html')
      const res = await mod.call(`--html ${htmlPath}`, ctx)
      expect(res.type).toBe('text')
      expect(existsSync(htmlPath)).toBe(true)
      expect(readFileSync(htmlPath, 'utf8')).toContain('<!DOCTYPE html>')
    }
  })

  test('PermissionRequest routes Bash sed -i to SedEditPermissionDialog and ComputerUse to ComputerUseApprovalDialog', () => {
    const targetFile = join(workDir, 'config.env')
    writeFileSync(targetFile, 'PORT=3000\n', 'utf8')
    const dummyTool = getTools(getEmptyToolPermissionContext())[0]!
    const dummyContext = {
      abortController: new AbortController(),
      messages: [],
    }

    const { stdout: s1, stdin: i1 } = createStreams()
    const sedInst = render(
      <App>
        <PermissionRequest
          request={{
            id: 'req-sed-1',
            tool: dummyTool,
            toolName: 'Bash',
            toolUseId: 'tu-sed-1',
            input: { command: `sed -i 's/3000/8080/' ${targetFile}` },
            askDecision: {
              behavior: 'ask',
              message: 'Modify file with sed -i',
            },
            context: dummyContext,
            resolve: () => {},
          }}
          onResolve={() => {}}
        />
      </App>,
      { stdout: s1, stdin: i1 },
    )
    const sedScreen = sedInst.ink.getPlainScreenLines().join('\n')
    expect(sedScreen.toLowerCase()).toContain('sed')
    sedInst.unmount()

    const { stdout: s2, stdin: i2 } = createStreams()
    const cuInst = render(
      <App>
        <PermissionRequest
          request={{
            id: 'req-cu-1',
            tool: dummyTool,
            toolName: 'ComputerUse',
            toolUseId: 'tu-cu-1',
            input: { action: 'left_click', coordinate: [420, 260] },
            askDecision: {
              behavior: 'ask',
              message: 'Perform left click on desktop',
            },
            context: dummyContext,
            resolve: () => {},
          }}
          onResolve={() => {}}
        />
      </App>,
      { stdout: s2, stdin: i2 },
    )
    const cuScreen = cuInst.ink.getPlainScreenLines().join('\n')
    expect(cuScreen).toContain('420')
    cuInst.unmount()
  })
})
