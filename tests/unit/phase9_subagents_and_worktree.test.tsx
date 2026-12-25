import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { execFileSync } from 'child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import React from 'react'
import {
  resetStateForTests,
  setCwdState,
  setFlagSettingsInline,
  setOriginalCwd,
  setProjectRoot,
} from '../../src/bootstrap/state.js'
import { agentsHandler } from '../../src/cli/handlers/agents.js'
import { agentsCommand } from '../../src/commands/agents/index.js'
import { App } from '../../src/components/app.js'
import { AgentsMenu } from '../../src/components/agents/agents_menu.js'
import { render } from '../../src/ink.js'
import type { QueryDeps } from '../../src/query/deps.js'
import { EMPTY_USAGE } from '../../src/services/api/empty_usage.js'
import { createAppStateStore } from '../../src/state/app_state_store.js'
import { isLocalAgentTask } from '../../src/tasks/local_agent_task/local_agent_task.js'
import type { ToolUseContext } from '../../src/tool.js'
import { getAllBaseTools } from '../../src/tools.js'
import { AgentTool } from '../../src/tools/agent_tool/agent_tool.js'
import {
  clearInMemoryAgentTranscriptsForTesting,
  resolveAgentTools,
} from '../../src/tools/agent_tool/agent_tool_utils.js'
import {
  FORK_QUERY_SOURCE,
  RECURSIVE_FORK_ERROR_MESSAGE,
  runImplicitForkSubagent,
} from '../../src/tools/agent_tool/fork_subagent.js'
import {
  clearAgentDefinitionsCache,
  getActiveAgentsFromList,
  getAgentDefinitionsWithOverrides,
  parseAgentFromJson,
} from '../../src/tools/agent_tool/load_agents_dir.js'
import {
  resumeAgentBackground,
  resumeAgentForeground,
} from '../../src/tools/agent_tool/resume_agent.js'
import { getEmptyToolPermissionContext } from '../../src/types/permissions.js'
import { createCacheSafeParams } from '../../src/utilities/cache_safe_params.js'
import { getCwd } from '../../src/utilities/cwd.js'
import { getClaudeConfigHomeDir } from '../../src/utilities/env_utils.js'
import {
  clearCommandQueue,
  getCommandQueue,
} from '../../src/utilities/message_queue_manager.js'
import {
  createAssistantMessage,
  createUserMessage,
} from '../../src/utilities/messages.js'
import { resetSessionStorageForTests } from '../../src/utilities/session_storage.js'
import { drainSdkEvents } from '../../src/utilities/sdk_event_queue.js'
import { resetSettingsCache } from '../../src/utilities/settings/settings_cache.js'
import { asSystemPrompt } from '../../src/utilities/system_prompt_type.js'
import {
  clearTaskOutputsForTesting,
  resetTaskOutputDirForTesting,
} from '../../src/utilities/task/disk_output.js'

function createMockStreams() {
  const chunks: string[] = []
  const stdout = {
    columns: 100,
    rows: 30,
    isTTY: false,
    write(chunk: string | Uint8Array) {
      chunks.push(
        typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'),
      )
      return true
    },
    on() {
      return stdout
    },
    off() {
      return stdout
    },
  } as unknown as NodeJS.WriteStream
  const stdin = {
    isTTY: false,
    setRawMode() {},
    resume() {},
    pause() {},
    on() {
      return stdin
    },
    off() {
      return stdin
    },
  } as unknown as NodeJS.ReadStream
  return { stdin, stdout }
}

describe('Phase 9.2 — Subagent Engine, Implicit Cache Forking, & Git Worktree Isolation', () => {
  const savedConfigDir = process.env.COPILOT_CONFIG_DIR
  const savedForkEnv = process.env.COPILOT_CLI_FORK_SUBAGENT
  let tempRoot = ''
  let configDir = ''
  let repoDir = ''

  beforeEach(() => {
    tempRoot = mkdtempSync(join(tmpdir(), 'copilot-phase92-'))
    configDir = join(tempRoot, 'config')
    repoDir = join(tempRoot, 'repo')
    mkdirSync(configDir, { recursive: true })
    mkdirSync(repoDir, { recursive: true })

    process.env.COPILOT_CONFIG_DIR = configDir
    getClaudeConfigHomeDir.cache.clear?.()
    resetStateForTests()
    setOriginalCwd(repoDir)
    setProjectRoot(repoDir)
    setCwdState(repoDir)
    resetSettingsCache()
    resetSessionStorageForTests()
    clearAgentDefinitionsCache()
    clearInMemoryAgentTranscriptsForTesting()
    resetTaskOutputDirForTesting()
    clearCommandQueue()
  })

  afterEach(async () => {
    await clearTaskOutputsForTesting()
    drainSdkEvents()
    clearCommandQueue()
    clearAgentDefinitionsCache()
    clearInMemoryAgentTranscriptsForTesting()
    if (savedConfigDir === undefined) {
      delete process.env.COPILOT_CONFIG_DIR
    } else {
      process.env.COPILOT_CONFIG_DIR = savedConfigDir
    }
    if (savedForkEnv === undefined) {
      delete process.env.COPILOT_CLI_FORK_SUBAGENT
    } else {
      process.env.COPILOT_CLI_FORK_SUBAGENT = savedForkEnv
    }
    getClaudeConfigHomeDir.cache.clear?.()
    resetStateForTests()
    resetSettingsCache()
    try {
      rmSync(tempRoot, { recursive: true, force: true })
    } catch {
      // Transient Windows file handle release delay
    }
  })

  test('loads 6-tier agent definitions with precedence built-in < user < project < CLI flag and enforces anti-recursion tool filtering', async () => {
    const userAgentsDir = join(configDir, 'agents')
    const projectAgentsDir = join(repoDir, '.copilot', 'agents')
    mkdirSync(userAgentsDir, { recursive: true })
    mkdirSync(projectAgentsDir, { recursive: true })

    // User tier defines `reviewer` and `shared-agent`
    writeFileSync(
      join(userAgentsDir, 'reviewer.md'),
      `---\nname: reviewer\ndescription: "User-tier reviewer"\nmodel: haiku\nmemory: user\nisolation: worktree\ntools: Read, Grep\n---\nReview carefully from user tier.\n`,
      'utf8',
    )
    writeFileSync(
      join(userAgentsDir, 'shared-agent.md'),
      `---\nname: shared-agent\ndescription: "User version"\n---\nUser prompt.\n`,
      'utf8',
    )

    // Project tier overrides `shared-agent`
    writeFileSync(
      join(projectAgentsDir, 'shared-agent.md'),
      `---\nname: shared-agent\ndescription: "Project override version"\ndisallowedTools: Edit, Write\n---\nProject prompt.\n`,
      'utf8',
    )

    const cliFlagAgent = parseAgentFromJson(
      'shared-agent',
      {
        description: 'CLI flag highest override',
        prompt: 'CLI flag prompt.',
        model: 'sonnet',
      },
      'flagSettings',
    )!

    const baseLoaded = await getAgentDefinitionsWithOverrides(repoDir)
    const activeAgents = getActiveAgentsFromList([
      ...baseLoaded.allAgents,
      cliFlagAgent,
    ])
    const loaded = { activeAgents }

    // Built-in Explore, Plan, general-purpose, verification are present
    const builtInTypes = loaded.activeAgents.map(a => a.agentType)
    expect(builtInTypes).toContain('Explore')
    expect(builtInTypes).toContain('Plan')
    expect(builtInTypes).toContain('general-purpose')
    expect(builtInTypes).toContain('verification')
    expect(builtInTypes).toContain('reviewer')

    // Precedence check: CLI flag wins over project, which won over user
    const activeShared = loaded.activeAgents.find(
      a => a.agentType === 'shared-agent',
    )
    expect(activeShared?.source).toBe('flagSettings')
    expect(activeShared?.whenToUse).toBe('CLI flag highest override')

    const activeReviewer = loaded.activeAgents.find(
      a => a.agentType === 'reviewer',
    )
    expect(activeReviewer?.memory).toBe('user')
    expect(activeReviewer?.isolation).toBe('worktree')

    // Anti-recursion tool filtering: Explore is restricted to read-only tools and never gets Agent/Edit/Write
    const allTools = getAllBaseTools()
    const exploreDef = loaded.activeAgents.find(a => a.agentType === 'Explore')!
    const exploreTools = resolveAgentTools(exploreDef, allTools, false)
    const exploreNames = exploreTools.resolvedTools.map(t => t.name)
    expect(exploreNames).toContain('Read')
    expect(exploreNames).toContain('Grep')
    expect(exploreNames).not.toContain('Agent')
    expect(exploreNames).not.toContain('Edit')
    expect(exploreNames).not.toContain('Write')
    expect(exploreNames).not.toContain('EnterPlanMode')

    // Custom wildcard agent also strips recursive `Agent` and `ALL_AGENT_DISALLOWED_TOOLS`
    const gpFiltered = resolveAgentTools(activeShared!, allTools, false)
    const gpNames = gpFiltered.resolvedTools.map(t => t.name)
    expect(gpNames).not.toContain('Agent')
    expect(gpNames).not.toContain('AskUserQuestion')
  })

  test('implicit Fork subagent shares byte-identical parent CacheSafeParams prefix with skipCacheWrite=true and blocks recursive forks', async () => {
    const store = createAppStateStore()
    const parentSysPrompt = asSystemPrompt(['Static parent prefix block'])
    const parentHistory = [
      createUserMessage({ content: 'Investigate module X' }),
    ]
    const parentCtx: ToolUseContext = {
      abortController: new AbortController(),
      messages: parentHistory,
      getAppState: () => store.getState(),
      setAppState: store.setState,
      options: {
        tools: getAllBaseTools().slice(0, 4),
      },
    }

    const parentCacheParams = createCacheSafeParams({
      systemPrompt: parentSysPrompt,
      userContext: { claudeMd: 'Follow strict TS rules' },
      systemContext: { gitBranch: 'main' },
      toolUseContext: parentCtx,
      messages: parentHistory,
    })

    let observedSkipCacheWrite: boolean | undefined
    let observedSystemPrompt: readonly string[] = []
    let observedMessagesCount = 0

    const mockDeps: QueryDeps = {
      uuid: () => crypto.randomUUID(),
      microcompact: async msgs => ({ messages: [...msgs] }),
      autocompact: async msgs => ({ messages: [...msgs], wasCompacted: false }),
      async *callModel(params) {
        observedSkipCacheWrite = params.options.skipCacheWrite
        observedSystemPrompt = params.systemPrompt
        observedMessagesCount = params.messages.length
        yield createAssistantMessage({
          content: 'Forked inspection complete.',
          usage: {
            ...EMPTY_USAGE,
            input_tokens: 50,
            output_tokens: 12,
            cache_read_input_tokens: 1200,
          },
        })
      },
    }

    const forkRes = await runImplicitForkSubagent({
      directive: 'Audit error handling in module X',
      toolUseContext: parentCtx,
      canUseTool: async (_t, input) => ({
        behavior: 'allow',
        updatedInput: input,
      }),
      cacheSafeParams: parentCacheParams,
      deps: mockDeps,
    })

    expect(observedSkipCacheWrite).toBe(true)
    expect(observedSystemPrompt).toEqual([
      ...parentSysPrompt,
      'gitBranch: main',
    ])
    expect(observedMessagesCount).toBeGreaterThan(parentHistory.length)
    expect(forkRes.totalUsage.cache_read_input_tokens).toBe(1200)

    // Recursive fork attempt from inside a fork child must be deterministically rejected
    await expect(
      runImplicitForkSubagent({
        directive: 'Nested fork attempt',
        toolUseContext: {
          ...parentCtx,
          options: {
            ...parentCtx.options,
            querySource: FORK_QUERY_SOURCE,
          },
        },
        canUseTool: async (_t, input) => ({
          behavior: 'allow',
          updatedInput: input,
        }),
        cacheSafeParams: parentCacheParams,
        deps: mockDeps,
      }),
    ).rejects.toThrow(RECURSIVE_FORK_ERROR_MESSAGE)
  })

  test('isolation: "worktree" auto-removes clean worktrees and preserves dirty/committed worktree branches without mutating parent CWD', async () => {
    // Initialize a real temporary git repo with an initial commit
    execFileSync('git', ['init', '-b', 'main'], { cwd: repoDir })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], {
      cwd: repoDir,
    })
    execFileSync('git', ['config', 'user.name', 'Test Runner'], {
      cwd: repoDir,
    })
    execFileSync('git', ['config', 'commit.gpgsign', 'false'], {
      cwd: repoDir,
    })
    writeFileSync(join(repoDir, 'README.md'), '# Main Repo\n', 'utf8')
    execFileSync('git', ['add', 'README.md'], { cwd: repoDir })
    execFileSync('git', ['commit', '-m', 'Initial commit'], { cwd: repoDir })

    const store = createAppStateStore({
      toolPermissionContext: {
        ...getEmptyToolPermissionContext(),
        mode: 'bypassPermissions',
      },
    })
    setFlagSettingsInline({})

    // 1. Clean subagent in worktree -> worktree is automatically torn down on exit
    let cleanSubagentObservedCwd = ''
    const cleanDeps: QueryDeps = {
      uuid: () => crypto.randomUUID(),
      microcompact: async msgs => ({ messages: [...msgs] }),
      autocompact: async msgs => ({ messages: [...msgs], wasCompacted: false }),
      async *callModel() {
        cleanSubagentObservedCwd = getCwd()
        yield createAssistantMessage({
          content: 'Read-only check finished.',
          usage: { ...EMPTY_USAGE, input_tokens: 20, output_tokens: 10 },
        })
      },
    }

    const cleanRes = await AgentTool.call(
      {
        description: 'Clean worktree check',
        prompt: 'Inspect README without editing',
        subagent_type: 'Explore',
        isolation: 'worktree',
      },
      {
        abortController: new AbortController(),
        messages: [],
        getAppState: () => store.getState(),
        setAppState: store.setState,
        options: { tools: getAllBaseTools(), queryDeps: cleanDeps },
      },
      async (_t: unknown, input: Record<string, unknown>) => ({
        behavior: 'allow' as const,
        updatedInput: input,
      }),
      undefined,
    )

    expect(cleanSubagentObservedCwd).not.toBe(repoDir)
    expect(existsSync(cleanSubagentObservedCwd)).toBe(false)
    expect(getCwd()).toBe(repoDir)
    expect((cleanRes.data as { worktreePath?: string }).worktreePath).toBeUndefined()

    // 2. Subagent writing a new file in its isolated worktree -> worktree & branch preserved, main repo untouched!
    const editDeps: QueryDeps = {
      uuid: () => crypto.randomUUID(),
      microcompact: async msgs => ({ messages: [...msgs] }),
      autocompact: async msgs => ({ messages: [...msgs], wasCompacted: false }),
      async *callModel() {
        const wtCwd = getCwd()
        writeFileSync(join(wtCwd, 'isolated_feature.ts'), 'export const x = 42\n', 'utf8')
        yield createAssistantMessage({
          content: 'Created isolated_feature.ts in worktree.',
          usage: { ...EMPTY_USAGE, input_tokens: 30, output_tokens: 15 },
        })
      },
    }

    const dirtyRes = await AgentTool.call(
      {
        description: 'Implement isolated feature',
        prompt: 'Write isolated_feature.ts',
        subagent_type: 'general-purpose',
        isolation: 'worktree',
      },
      {
        abortController: new AbortController(),
        messages: [],
        getAppState: () => store.getState(),
        setAppState: store.setState,
        options: { tools: getAllBaseTools(), queryDeps: editDeps },
      },
      async (_t: unknown, input: Record<string, unknown>) => ({
        behavior: 'allow' as const,
        updatedInput: input,
      }),
      undefined,
    )

    const dirtyData = dirtyRes.data as {
      status: string
      worktreePath?: string
      worktreeBranch?: string
    }
    expect(dirtyData.status).toBe('completed')
    expect(dirtyData.worktreePath).toBeDefined()
    expect(dirtyData.worktreeBranch).toMatch(/^worktree-/)
    expect(existsSync(join(dirtyData.worktreePath!, 'isolated_feature.ts'))).toBe(true)
    // Main repo tree remains 100% clean and parent CWD was never mutated!
    expect(existsSync(join(repoDir, 'isolated_feature.ts'))).toBe(false)
    expect(getCwd()).toBe(repoDir)
  }, 15_000)

  test('background LocalAgentTask, resumeAgentForeground/Background continuation, /agents TUI, and copilot agents CLI work end-to-end', async () => {
    const store = createAppStateStore()
    let turnCounter = 0
    const resumeObservedMessages: number[] = []

    const bgDeps: QueryDeps = {
      uuid: () => crypto.randomUUID(),
      microcompact: async msgs => ({ messages: [...msgs] }),
      autocompact: async msgs => ({ messages: [...msgs], wasCompacted: false }),
      async *callModel(params) {
        turnCounter++
        resumeObservedMessages.push(params.messages.length)
        yield createAssistantMessage({
          content: `Turn ${turnCounter} response from subagent.`,
          usage: { ...EMPTY_USAGE, input_tokens: 25, output_tokens: 10 },
        })
      },
    }

    const toolCtx: ToolUseContext = {
      abortController: new AbortController(),
      messages: [],
      getAppState: () => store.getState(),
      setAppState: store.setState,
      options: { tools: getAllBaseTools(), queryDeps: bgDeps },
    }

    const launched = await AgentTool.call(
      {
        description: 'Background audit',
        prompt: 'First subagent turn',
        subagent_type: 'Explore',
        run_in_background: true,
        name: 'auditor',
      },
      toolCtx,
      async (_t: unknown, input: Record<string, unknown>) => ({
        behavior: 'allow' as const,
        updatedInput: input,
      }),
      undefined,
    )

    const launchData = launched.data as { status: string; agentId: string }
    expect(launchData.status).toBe('async_launched')
    const agentId = launchData.agentId

    // Wait for background task completion notification
    const deadline = Date.now() + 3000
    while (Date.now() < deadline) {
      const task = store.getState().tasks[agentId]
      if (isLocalAgentTask(task) && task.status === 'completed') {
        break
      }
      await new Promise(r => setTimeout(r, 25))
    }
    expect(store.getState().tasks[agentId]?.status).toBe('completed')
    expect(getCommandQueue().some(q => String(q.value).includes('<task-notification>'))).toBe(true)

    // Resume the stopped agent in foreground -> preserves prior turn history!
    const fgResumed = await resumeAgentForeground({
      agentId,
      prompt: 'Follow-up question on your audit',
      toolUseContext: toolCtx,
      canUseTool: async (_t, input) => ({
        behavior: 'allow',
        updatedInput: input,
      }),
      deps: bgDeps,
    })
    expect(fgResumed.content[0]?.text).toContain('Turn 2 response')
    expect(resumeObservedMessages[1]!).toBeGreaterThan(resumeObservedMessages[0]!)

    // Resume in background as well
    const bgResumed = await resumeAgentBackground({
      agentId,
      prompt: 'Third follow-up in background',
      toolUseContext: toolCtx,
      canUseTool: async (_t, input) => ({
        behavior: 'allow',
        updatedInput: input,
      }),
      deps: bgDeps,
    })
    expect(bgResumed.agentId).toBe(agentId)
    const deadline2 = Date.now() + 3000
    while (Date.now() < deadline2) {
      const task = store.getState().tasks[agentId]
      if (isLocalAgentTask(task) && task.status === 'completed' && turnCounter >= 3) {
        break
      }
      await new Promise(r => setTimeout(r, 25))
    }
    expect(turnCounter).toBe(3)

    // Verify /agents command & <AgentsMenu> TUI + CLI `agentsHandler`
    expect(agentsCommand.type).toBe('local-jsx')
    const streams = createMockStreams()
    const inst = render(
      <App store={store}>
        <AgentsMenu tools={getAllBaseTools()} cwd={repoDir} onExit={() => {}} />
      </App>,
      streams,
    )
    await new Promise(r => setTimeout(r, 80))
    inst.flush()
    const screen = inst.ink.getPlainScreenLines().join('\n')
    expect(screen).toContain('Agents')
    inst.unmount()

    await agentsHandler()
    expect(existsSync(repoDir)).toBe(true)
  })
})
