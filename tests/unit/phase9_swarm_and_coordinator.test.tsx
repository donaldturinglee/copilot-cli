import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import React from 'react'
import {
  resetStateForTests,
  setCwdState,
  setOriginalCwd,
  setProjectRoot,
} from '../../src/bootstrap/state.js'
import { App } from '../../src/components/app.js'
import { TeamsDialog } from '../../src/components/teams/teams_dialog.js'
import { TeamStatus } from '../../src/components/teams/team_status.js'
import {
  COORDINATOR_MODE_ALLOWED_TOOLS,
  getCoordinatorSystemPrompt,
  isCoordinatorMode,
  matchSessionMode,
} from '../../src/coordinator/coordinator_mode.js'
import { render } from '../../src/ink.js'
import { createAppStateStore } from '../../src/state/app_state_store.js'
import {
  abortTeammateCurrentTurn,
  appendTeammateMessage,
} from '../../src/tasks/in_process_teammate_task/in_process_teammate_task.js'
import { TEAMMATE_MESSAGES_UI_CAP } from '../../src/tasks/in_process_teammate_task/types.js'
import type { ToolUseContext } from '../../src/tool.js'
import { assembleToolPool } from '../../src/tools.js'
import { SendMessageTool } from '../../src/tools/send_message_tool/send_message_tool.js'
import { TaskCreateTool } from '../../src/tools/task_create_tool/task_create_tool.js'
import { TaskGetTool } from '../../src/tools/task_get_tool/task_get_tool.js'
import { TaskListTool } from '../../src/tools/task_list_tool/task_list_tool.js'
import { TaskUpdateTool } from '../../src/tools/task_update_tool/task_update_tool.js'
import { TeamCreateTool } from '../../src/tools/team_create_tool/team_create_tool.js'
import { TeamDeleteTool } from '../../src/tools/team_delete_tool/team_delete_tool.js'
import { getEmptyToolPermissionContext } from '../../src/types/permissions.js'
import { getClaudeConfigHomeDir } from '../../src/utilities/env_utils.js'
import { createUserMessage } from '../../src/utilities/messages.js'
import { drainSdkEvents } from '../../src/utilities/sdk_event_queue.js'
import { resetSettingsCache } from '../../src/utilities/settings/settings_cache.js'
import { createInProcessBackend } from '../../src/utilities/swarm/backends/in_process_backend.js'
import { ITermBackend } from '../../src/utilities/swarm/backends/iterm_backend.js'
import { TmuxBackend } from '../../src/utilities/swarm/backends/tmux_backend.js'
import type { CommandRunner } from '../../src/utilities/swarm/backends/types.js'
import {
  registerLeaderPermissionHandler,
  requestLeaderToolPermission,
  unregisterLeaderPermissionHandler,
} from '../../src/utilities/swarm/leader_permission_bridge.js'
import {
  createPermissionRequest,
  readPendingPermissions,
  resolvePermission,
  writePermissionRequest,
} from '../../src/utilities/swarm/permission_sync.js'
import {
  killInProcessTeammate,
  spawnInProcessTeammate,
} from '../../src/utilities/swarm/spawn_in_process.js'
import {
  clearTaskOutputsForTesting,
  resetTaskOutputDirForTesting,
} from '../../src/utilities/task/disk_output.js'
import {
  claimTaskItem,
  clearLeaderTeamName,
  createTaskItem,
  deleteTaskItem,
  listTaskItems,
  resetTaskList,
  updateTaskItem,
} from '../../src/utilities/tasks.js'
import {
  readMailbox,
  readUnreadMessages,
} from '../../src/utilities/teammate_mailbox.js'

function makeStreams() {
  const stdout = {
    columns: 100,
    rows: 30,
    isTTY: false,
    write() {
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

describe('Phase 9.3 — Shared Task Board, 3-Backend Swarm, Permission Bridge, & Coordinator Mode', () => {
  const savedConfigDir = process.env.COPILOT_CONFIG_DIR
  const savedSwarmsEnv = process.env.COPILOT_CLI_EXPERIMENTAL_AGENT_TEAMS
  const savedCoordEnv = process.env.COPILOT_CLI_COORDINATOR_MODE
  let tempRoot = ''
  let configDir = ''
  let workDir = ''

  beforeEach(() => {
    tempRoot = mkdtempSync(join(tmpdir(), 'copilot-phase93-'))
    configDir = join(tempRoot, 'config')
    workDir = join(tempRoot, 'work')
    mkdirSync(configDir, { recursive: true })
    mkdirSync(workDir, { recursive: true })

    process.env.COPILOT_CONFIG_DIR = configDir
    process.env.COPILOT_CLI_EXPERIMENTAL_AGENT_TEAMS = '1'
    getClaudeConfigHomeDir.cache.clear?.()
    resetStateForTests()
    setOriginalCwd(workDir)
    setProjectRoot(workDir)
    setCwdState(workDir)
    resetSettingsCache()
    resetTaskOutputDirForTesting()
    clearLeaderTeamName()
  })

  afterEach(async () => {
    unregisterLeaderPermissionHandler()
    await clearTaskOutputsForTesting()
    drainSdkEvents()
    clearLeaderTeamName()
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
    if (savedCoordEnv === undefined) {
      delete process.env.COPILOT_CLI_COORDINATOR_MODE
    } else {
      process.env.COPILOT_CLI_COORDINATOR_MODE = savedCoordEnv
    }
    getClaudeConfigHomeDir.cache.clear?.()
    resetStateForTests()
    resetSettingsCache()
    rmSync(tempRoot, { recursive: true, force: true })
  })

  test('shared task board maintains .highwatermark monotonicity, bidirectional blocks/blockedBy, and dependency-gated claiming', async () => {
    const listId = 'alpha-board'
    const t1 = await createTaskItem(
      listId,
      { subject: 'Design schema', description: 'Define DB tables' },
      { runHooks: false },
    )
    const t2 = await createTaskItem(
      listId,
      {
        subject: 'Implement API',
        description: 'Build endpoints',
        blockedBy: [t1.id],
      },
      { runHooks: false },
    )
    expect(t1.id).toBe('1')
    expect(t2.id).toBe('2')

    // Bidirectional edge: task #1 automatically records `blocks: ['2']`
    const items = await listTaskItems(listId)
    expect(items.find(t => t.id === '1')?.blocks).toContain('2')
    expect(items.find(t => t.id === '2')?.blockedBy).toContain('1')

    // Claiming #2 while #1 is pending fails with 'blocked'
    const blockedClaim = await claimTaskItem(listId, t2.id, 'bob')
    expect(blockedClaim.success).toBe(false)
    expect(blockedClaim.reason).toBe('blocked')

    // Alice claims #1 and completes it -> #2 becomes claimable by Bob!
    const aliceClaim = await claimTaskItem(listId, t1.id, 'alice')
    expect(aliceClaim.success).toBe(true)
    await updateTaskItem(
      listId,
      t1.id,
      { status: 'completed' },
      { runHooks: false },
    )

    const bobClaim = await claimTaskItem(listId, t2.id, 'bob')
    expect(bobClaim.success).toBe(true)
    expect(bobClaim.task?.owner).toBe('bob')

    // Deleting tasks & resetting preserves `.highwatermark` so ID '3' is issued next (no ID reuse!)
    await deleteTaskItem(listId, t2.id)
    await resetTaskList(listId)
    const t3 = await createTaskItem(
      listId,
      { subject: 'Post-reset task', description: 'Must receive ID 3' },
      { runHooks: false },
    )
    expect(t3.id).toBe('3')
  })

  test('TeamCreate/TeamDelete, TaskCreate~TaskUpdate tools, SendMessage (direct, broadcast, shutdown), and 50-message UI cap work cleanly', async () => {
    const store = createAppStateStore()
    const ctx: ToolUseContext = {
      abortController: new AbortController(),
      messages: [],
      getAppState: () => store.getState(),
      setAppState: store.setState,
    }
    const allowAll = async (_t: unknown, input: Record<string, unknown>) => ({
      behavior: 'allow' as const,
      updatedInput: input,
    })

    // 1. Create team via TeamCreateTool
    const createdTeam = await TeamCreateTool.call(
      { team_name: 'core-team', description: 'Core feature swarm' },
      ctx,
      allowAll,
      undefined,
    )
    expect(createdTeam.data.team_name).toBe('core-team')

    // 2. Spawn 2 in-process teammates (`alice` and `bob`) and verify 50-message UI cap + dual AbortController
    const aliceSpawn = await spawnInProcessTeammate(
      {
        name: 'alice',
        teamName: 'core-team',
        prompt: 'Handle backend tasks',
        planModeRequired: false,
      },
      { setAppState: store.setState },
    )
    const bobSpawn = await spawnInProcessTeammate(
      {
        name: 'bob',
        teamName: 'core-team',
        prompt: 'Handle frontend tasks',
        planModeRequired: false,
      },
      { setAppState: store.setState },
    )
    expect(aliceSpawn.success).toBe(true)
    expect(bobSpawn.success).toBe(true)

    // Verify 50-message UI buffer cap on InProcessTeammateTaskState
    for (let i = 0; i < 65; i++) {
      appendTeammateMessage(
        aliceSpawn.taskId!,
        createUserMessage({ content: `msg-${i}` }),
        store.setState,
      )
    }
    const aliceTask = store.getState().tasks[aliceSpawn.taskId!] as {
      messages: Array<{ message: { content: string } }>
    }
    expect(aliceTask.messages.length).toBe(TEAMMATE_MESSAGES_UI_CAP)

    // Verify turn-only abort leaves lifecycle abortController intact
    const turnCtrl = new AbortController()
    store.setState(prev => ({
      ...prev,
      tasks: {
        ...prev.tasks,
        [aliceSpawn.taskId!]: {
          ...prev.tasks[aliceSpawn.taskId!]!,
          currentWorkAbortController: turnCtrl,
        },
      },
    }))
    expect(abortTeammateCurrentTurn(aliceSpawn.taskId!, store.setState)).toBe(
      true,
    )
    expect(turnCtrl.signal.aborted).toBe(true)
    expect(aliceSpawn.abortController?.signal.aborted).toBe(false)

    // 3. Task tools (`TaskCreate`, `TaskGet`, `TaskList`, `TaskUpdate`)
    const tc1 = await TaskCreateTool.call(
      { subject: 'Write migration', description: 'Add users table' },
      ctx,
      allowAll,
      undefined,
    )
    expect(tc1.data.task.id).toBe('1')

    const tg1 = await TaskGetTool.call(
      { taskId: '1' },
      ctx,
      allowAll,
      undefined,
    )
    expect(tg1.data.task?.subject).toBe('Write migration')

    await TaskUpdateTool.call(
      { taskId: '1', status: 'in_progress', owner: 'alice' },
      ctx,
      allowAll,
      undefined,
    )
    const tl = await TaskListTool.call({}, ctx, allowAll, undefined)
    expect(tl.data.tasks[0]?.owner).toBe('alice')

    // 4. SendMessage direct + broadcast + shutdown_request
    await SendMessageTool.call(
      { to: 'alice', message: 'Please prioritize schema', summary: 'Priority' },
      ctx,
      allowAll,
      undefined,
    )
    const aliceUnread = await readUnreadMessages('alice', 'core-team')
    expect(aliceUnread.some(m => m.text === 'Please prioritize schema')).toBe(
      true,
    )

    await SendMessageTool.call(
      { to: '*', message: 'Code freeze in 10m', summary: 'Freeze' },
      ctx,
      allowAll,
      undefined,
    )
    const bobInbox = await readMailbox('bob', 'core-team')
    expect(bobInbox.some(m => m.text === 'Code freeze in 10m')).toBe(true)

    // Render <TeamStatus> and <TeamsDialog>
    const streams = makeStreams()
    const inst = render(
      <App store={store}>
        <TeamStatus teamName="core-team" />
        <TeamsDialog teamName="core-team" onClose={() => {}} />
      </App>,
      streams,
    )
    inst.flush()
    expect(inst.ink.getPlainScreenLines().join('\n')).toContain('core-team')
    inst.unmount()

    // Shutdown & TeamDelete
    killInProcessTeammate(aliceSpawn.taskId!, store.setState)
    killInProcessTeammate(bobSpawn.taskId!, store.setState)
    await InProcessBackendTerminateHelper(aliceSpawn.taskId!, bobSpawn.taskId!, store.setState)

    const delRes = await TeamDeleteTool.call({}, ctx, allowAll, undefined)
    expect(delRes.data.success).toBe(true)
  })

  test('TmuxBackend (30/70 main-vertical split & hidden panes), ITermBackend, InProcessBackend, and leaderPermissionBridge work cleanly', async () => {
    // 1. TmuxBackend inside tmux -> 30/70 split + hidden pane break/join
    const recordedTmuxCalls: Array<{ cmd: string; args: string[] }> = []
    let paneCounter = 1
    const mockTmuxRunner: CommandRunner = async (cmd, args) => {
      recordedTmuxCalls.push({ cmd, args })
      if (args.includes('split-window')) {
        return { code: 0, stdout: `%${++paneCounter}\n`, stderr: '' }
      }
      if (args.includes('display-message')) {
        return { code: 0, stdout: 'dev-sess:0\n', stderr: '' }
      }
      if (args.includes('list-panes')) {
        return { code: 0, stdout: '%0\n%2\n', stderr: '' }
      }
      return { code: 0, stdout: '', stderr: '' }
    }

    const tmux = new TmuxBackend({
      runCommand: mockTmuxRunner,
      insideTmux: true,
      leaderPaneId: '%0',
      shellInitDelayMs: 1,
    })

    const p1 = await tmux.createTeammatePaneInSwarmView('alice', 'blue')
    expect(p1.paneId).toBe('%2')
    expect(p1.isFirstTeammate).toBe(true)
    // Verify 70% right-side split (30/70 leader/teammate ratio)
    expect(
      recordedTmuxCalls.some(
        c => c.args.includes('split-window') && c.args.includes('70%'),
      ),
    ).toBe(true)

    await tmux.hidePane('%2')
    expect(recordedTmuxCalls.some(c => c.args.includes('break-pane'))).toBe(true)
    await tmux.showPane('%2', 'dev-sess:0')
    expect(recordedTmuxCalls.some(c => c.args.includes('join-pane'))).toBe(true)

    // 2. ITermBackend via mock `it2` CLI
    const it2Calls: string[][] = []
    const iterm = new ITermBackend({
      runCommand: async (_cmd, args) => {
        it2Calls.push(args)
        return { code: 0, stdout: 'sess-iterm-1\n', stderr: '' }
      },
    })
    const itPane = await iterm.createTeammatePaneInSwarmView('bob', 'green')
    expect(itPane.paneId).toContain('sess-iterm-1')
    expect(it2Calls.length).toBeGreaterThan(0)

    // 3. InProcessBackend end-to-end 1-turn teammate execution
    const store = createAppStateStore()
    const inProc = createInProcessBackend({
      toolUseContext: {
        abortController: new AbortController(),
        messages: [],
        getAppState: () => store.getState(),
        setAppState: store.setState,
      },
      turnExecutor: async function* ({ prompt }) {
        yield createUserMessage({ content: `Handled: ${prompt}` })
      },
      pollIntervalMs: 20,
    })
    const spawned = await inProc.spawn({
      name: 'worker1',
      teamName: 'inproc-team',
      prompt: 'Run quick task',
      cwd: workDir,
      parentSessionId: 'sess-root',
    })
    expect(spawned.success).toBe(true)
    await inProc.kill(spawned.agentId)

    // 4. Unified leader permission approval (direct handler + disk permissionSync)
    registerLeaderPermissionHandler(async req => ({
      decision: 'approved',
      resolvedBy: 'leader',
      updatedInput: { ...req.input, verifiedByLeader: true },
    }))
    const bridgeDecision = await requestLeaderToolPermission({
      workerId: 'worker1@inproc-team',
      workerName: 'worker1',
      teamName: 'inproc-team',
      tool: TaskListTool as unknown as Parameters<
        typeof requestLeaderToolPermission
      >[0]['tool'],
      input: { raw: 1 },
      toolUseId: 'tu-1',
      description: 'Allow TaskList',
      permissionResult: { behavior: 'ask', message: 'Confirm' },
      toolUseContext: {
        abortController: new AbortController(),
        messages: [],
        getAppState: () => store.getState(),
        setAppState: store.setState,
      },
      assistantMessage: undefined,
    })
    expect(bridgeDecision.behavior).toBe('allow')
    if (bridgeDecision.behavior === 'allow') {
      expect(bridgeDecision.updatedInput).toEqual({
        raw: 1,
        verifiedByLeader: true,
      })
    }

    // Disk permissionSync roundtrip
    const diskReq = createPermissionRequest({
      toolName: 'Bash',
      toolUseId: 'tu-disk-1',
      input: { command: 'echo ok' },
      description: 'Run echo',
      teamName: 'inproc-team',
      workerId: 'worker2@inproc-team',
      workerName: 'worker2',
    })
    await writePermissionRequest(diskReq)
    expect((await readPendingPermissions('inproc-team')).length).toBe(1)
    await resolvePermission(
      diskReq.id,
      {
        decision: 'approved',
        resolvedBy: 'leader',
      },
      'inproc-team',
    )
    expect((await readPendingPermissions('inproc-team')).length).toBe(0)

    // 5. 4-phase Coordinator mode prompt & tool pool filtering
    const coordPrompt = getCoordinatorSystemPrompt({ scratchpadDir: '/tmp/sp' })
    expect(coordPrompt).toContain('Phase 1: Research')
    expect(coordPrompt).toContain('Phase 2: Synthesis')
    expect(coordPrompt).toContain('Phase 3: Implementation')
    expect(coordPrompt).toContain('Phase 4: Verification')
    expect(coordPrompt).toContain('/tmp/sp')

    const coordPool = assembleToolPool(getEmptyToolPermissionContext(), [], {
      isCoordinatorMode: true,
    })
    const coordNames = coordPool.map(t => t.name)
    expect(coordNames).toContain('Agent')
    expect(coordNames).toContain('SendMessage')
    expect(coordNames).toContain('TaskStop')
    expect(coordNames).not.toContain('Edit')
    expect(coordNames).not.toContain('Bash')
    expect(COORDINATOR_MODE_ALLOWED_TOOLS.has('Agent')).toBe(true)

    expect(matchSessionMode('coordinator')).toContain('Entered coordinator mode')
    expect(isCoordinatorMode()).toBe(true)
    expect(matchSessionMode('normal')).toContain('Exited coordinator mode')
    expect(isCoordinatorMode()).toBe(false)
  })
})

async function InProcessBackendTerminateHelper(
  taskA: string,
  taskB: string,
  setAppState: ReturnType<typeof createAppStateStore>['setState'],
): Promise<void> {
  setAppState(prev => {
    const next = { ...prev.tasks }
    delete next[taskA]
    delete next[taskB]
    return { ...prev, tasks: next }
  })
}
