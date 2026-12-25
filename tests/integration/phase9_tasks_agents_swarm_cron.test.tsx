import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  resetStateForTests,
  setCwdState,
  setOriginalCwd,
  setProjectRoot,
} from '../../src/bootstrap/state.js'
import { getCommands } from '../../src/commands.js'
import type { QueryDeps } from '../../src/query/deps.js'
import { EMPTY_USAGE } from '../../src/services/api/empty_usage.js'
import { createAppStateStore } from '../../src/state/app_state_store.js'
import { spawnLocalShellTask } from '../../src/tasks/local_shell_task/local_shell_task.js'
import type { ToolUseContext } from '../../src/tool.js'
import { assembleToolPool } from '../../src/tools.js'
import { AgentTool } from '../../src/tools/agent_tool/agent_tool.js'
import { CronCreateTool } from '../../src/tools/schedule_cron_tool/cron_create_tool.js'
import { CronDeleteTool } from '../../src/tools/schedule_cron_tool/cron_delete_tool.js'
import { CronListTool } from '../../src/tools/schedule_cron_tool/cron_list_tool.js'
import { SendMessageTool } from '../../src/tools/send_message_tool/send_message_tool.js'
import { TaskCreateTool } from '../../src/tools/task_create_tool/task_create_tool.js'
import { TaskOutputTool } from '../../src/tools/task_output_tool/task_output_tool.js'
import { TaskStopTool } from '../../src/tools/task_stop_tool/task_stop_tool.js'
import { TaskUpdateTool } from '../../src/tools/task_update_tool/task_update_tool.js'
import { TeamCreateTool } from '../../src/tools/team_create_tool/team_create_tool.js'
import { TeamDeleteTool } from '../../src/tools/team_delete_tool/team_delete_tool.js'
import { getEmptyToolPermissionContext } from '../../src/types/permissions.js'
import { createCronScheduler } from '../../src/utilities/cron_scheduler.js'
import { getClaudeConfigHomeDir } from '../../src/utilities/env_utils.js'
import { setFeatureOverrideForTesting } from '../../src/utilities/feature_flags.js'
import {
  clearCommandQueue,
  dequeue,
} from '../../src/utilities/message_queue_manager.js'
import { createAssistantMessage } from '../../src/utilities/messages.js'
import { drainSdkEvents } from '../../src/utilities/sdk_event_queue.js'
import { resetSettingsCache } from '../../src/utilities/settings/settings_cache.js'
import {
  killInProcessTeammate,
  spawnInProcessTeammate,
} from '../../src/utilities/swarm/spawn_in_process.js'
import {
  clearTaskOutputsForTesting,
  resetTaskOutputDirForTesting,
} from '../../src/utilities/task/disk_output.js'

describe('Phase 9 End-to-End Integration — Tasks, Subagents, Swarm, & Cron', () => {
  const savedConfigDir = process.env.COPILOT_CONFIG_DIR
  const savedSwarmsEnv = process.env.COPILOT_CLI_EXPERIMENTAL_AGENT_TEAMS
  let tempRoot = ''
  let configDir = ''
  let projectDir = ''

  beforeEach(() => {
    tempRoot = mkdtempSync(join(tmpdir(), 'copilot-phase9-e2e-'))
    configDir = join(tempRoot, 'config')
    projectDir = join(tempRoot, 'project')
    mkdirSync(configDir, { recursive: true })
    mkdirSync(projectDir, { recursive: true })

    process.env.COPILOT_CONFIG_DIR = configDir
    process.env.COPILOT_CLI_EXPERIMENTAL_AGENT_TEAMS = '1'
    setFeatureOverrideForTesting('AGENT_TRIGGERS', true)
    getClaudeConfigHomeDir.cache.clear?.()
    resetStateForTests()
    setOriginalCwd(projectDir)
    setProjectRoot(projectDir)
    setCwdState(projectDir)
    resetSettingsCache()
    resetTaskOutputDirForTesting()
    clearCommandQueue()
  })

  afterEach(async () => {
    await clearTaskOutputsForTesting()
    drainSdkEvents()
    clearCommandQueue()
    setFeatureOverrideForTesting('AGENT_TRIGGERS', undefined)
    if (savedConfigDir === undefined) {
      delete process.env.COPILOT_CONFIG_DIR
    } else {
      process.env.COPILOT_CONFIG_DIR = savedConfigDir
    }
    if (savedSwarmsEnv === undefined) {
      delete process.env.COPILOT_CLI_EXPERIMENTAL_AGENT_TEAMS
    } else {
      process.env.COPILOT_CLI_EXPERIMENTAL_AGENT_TEAMS = savedSwarmsEnv
    }
    getClaudeConfigHomeDir.cache.clear?.()
    resetStateForTests()
    resetSettingsCache()
    try {
      rmSync(tempRoot, { recursive: true, force: true })
    } catch {
      // Transient Windows child-process handle release delay
    }
  })

  test('assembles all Phase 9 tools & slash commands and orchestrates shell tasks, parallel subagents, swarm task board, and cron scheduling', async () => {
    const store = createAppStateStore()
    const tools = assembleToolPool(getEmptyToolPermissionContext(), [])
    const toolNames = tools.map(t => t.name)

    expect(toolNames).toContain('Agent')
    expect(toolNames).toContain('TaskOutput')
    expect(toolNames).toContain('TaskStop')
    expect(toolNames).toContain('TeamCreate')
    expect(toolNames).toContain('TeamDelete')
    expect(toolNames).toContain('SendMessage')
    expect(toolNames).toContain('TaskCreate')
    expect(toolNames).toContain('TaskGet')
    expect(toolNames).toContain('TaskList')
    expect(toolNames).toContain('TaskUpdate')
    expect(toolNames).toContain('CronCreate')
    expect(toolNames).toContain('CronDelete')
    expect(toolNames).toContain('CronList')

    const commands = await getCommands(projectDir)
    const commandNames = commands.map(c => c.name)
    expect(commandNames).toContain('tasks')
    expect(commandNames).toContain('agents')

    const allowAll = async (_t: unknown, input: Record<string, unknown>) => ({
      behavior: 'allow' as const,
      updatedInput: input,
    })
    const deps: QueryDeps = {
      uuid: () => crypto.randomUUID(),
      microcompact: async msgs => ({ messages: [...msgs] }),
      autocompact: async msgs => ({ messages: [...msgs], wasCompacted: false }),
      async *callModel(params) {
        yield createAssistantMessage({
          content: `Subagent result (${params.messages.length} msgs)`,
          usage: { ...EMPTY_USAGE, input_tokens: 15, output_tokens: 8 },
        })
      },
    }
    const ctx: ToolUseContext = {
      abortController: new AbortController(),
      messages: [],
      getAppState: () => store.getState(),
      setAppState: store.setState,
      options: { tools, queryDeps: deps },
    }

    // 1. Background shell task -> TaskOutput (blocking) -> TaskStop
    const shellHandle = await spawnLocalShellTask(
      { command: 'echo phase9-shell-ready', description: 'Echo readiness' },
      {
        abortController: ctx.abortController,
        getAppState: () => store.getState(),
        setAppState: store.setState,
      },
    )
    const outRes = await TaskOutputTool.call(
      { task_id: shellHandle.taskId, block: true, timeout: 5000 },
      ctx,
      allowAll,
      undefined,
    )
    expect(outRes.data.task?.output).toContain('phase9-shell-ready')

    // Spawn a sleeper and stop via TaskStopTool
    const sleeper = await spawnLocalShellTask(
      {
        command:
          process.platform === 'win32'
            ? 'ping -n 10 127.0.0.1'
            : 'sleep 10',
        description: 'Long sleeper',
      },
      {
        abortController: ctx.abortController,
        getAppState: () => store.getState(),
        setAppState: store.setState,
      },
    )
    const stopRes = await TaskStopTool.call(
      { task_id: sleeper.taskId },
      ctx,
      allowAll,
      undefined,
    )
    expect(stopRes.data.task_id).toBe(sleeper.taskId)
    expect(store.getState().tasks[sleeper.taskId]?.status).toBe('killed')

    // 2. Parallel Explore subagents via AgentTool
    const [exploreA, exploreB] = await Promise.all([
      AgentTool.call(
        {
          description: 'Explore module A',
          prompt: 'Summarize module A',
          subagent_type: 'Explore',
        },
        ctx,
        allowAll,
        undefined,
      ),
      AgentTool.call(
        {
          description: 'Explore module B',
          prompt: 'Summarize module B',
          subagent_type: 'Explore',
        },
        ctx,
        allowAll,
        undefined,
      ),
    ])
    expect((exploreA.data as { status: string }).status).toBe('completed')
    expect((exploreB.data as { status: string }).status).toBe('completed')

    // 3. Swarm Team + Shared Task Board + SendMessage
    await TeamCreateTool.call(
      { team_name: 'e2e-swarm', description: 'Integration test swarm' },
      ctx,
      allowAll,
      undefined,
    )
    const worker = await spawnInProcessTeammate(
      {
        name: 'verifier',
        teamName: 'e2e-swarm',
        prompt: 'Verify Phase 9 E2E',
        planModeRequired: false,
      },
      { setAppState: store.setState },
    )
    const createdTask = await TaskCreateTool.call(
      { subject: 'Verify E2E flow', description: 'Run Phase 9 assertions' },
      ctx,
      allowAll,
      undefined,
    )
    await TaskUpdateTool.call(
      { taskId: createdTask.data.task.id, status: 'completed' },
      ctx,
      allowAll,
      undefined,
    )
    await SendMessageTool.call(
      { to: 'verifier', message: 'Task #1 verified!' },
      ctx,
      allowAll,
      undefined,
    )
    killInProcessTeammate(worker.taskId!, store.setState)
    await TeamDeleteTool.call({}, ctx, allowAll, undefined)

    // 4. CronCreate -> CronList -> CronScheduler tick -> CronDelete
    clearCommandQueue()
    const cronCreated = await CronCreateTool.call(
      {
        cron: '*/5 * * * *',
        prompt: 'Check CI health',
        recurring: true,
        durable: false,
      },
      ctx,
      allowAll,
      undefined,
    )
    const listed = await CronListTool.call({}, ctx, allowAll, undefined)
    expect(listed.data.jobs.some(j => j.id === cronCreated.data.id)).toBe(true)

    const firedPrompts: string[] = []
    const scheduler = createCronScheduler({
      dir: projectDir,
      onFire: p => firedPrompts.push(p),
      isLoading: () => false,
    })
    await scheduler.tickNowForTesting(Date.now() + 10 * 60 * 1000)
    expect(firedPrompts).toContain('Check CI health')
    void dequeue()

    const deleted = await CronDeleteTool.call(
      { id: cronCreated.data.id },
      ctx,
      allowAll,
      undefined,
    )
    expect(deleted.data.id).toBe(cronCreated.data.id)
  }, 15_000)
})
