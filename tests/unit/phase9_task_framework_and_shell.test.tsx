import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import React from 'react'
import { PassThrough } from 'stream'
import {
  resetStateForTests,
  setCwdState,
  setOriginalCwd,
} from '../../src/bootstrap/state.js'
import { tasksCommand } from '../../src/commands/tasks/index.js'
import { App } from '../../src/components/app.js'
import { TaskListV2 } from '../../src/components/task_list_v2.js'
import { BackgroundTaskStatus } from '../../src/components/tasks/background_task_status.js'
import { BackgroundTasksDialog } from '../../src/components/tasks/background_tasks_dialog.js'
import { render } from '../../src/ink/root.js'
import { readLastConsolidatedAt } from '../../src/services/auto_dream/consolidation_lock.js'
import { createAppStateStore } from '../../src/state/app_state_store.js'
import {
  createTaskStateBase,
  generateTaskId,
  isValidTaskId,
  type TaskType,
} from '../../src/task.js'
import {
  getAllTasks,
  getTaskByType,
  registerTaskHandler,
} from '../../src/tasks.js'
import {
  DreamTask,
  isDreamTask,
  spawnDreamTask,
} from '../../src/tasks/dream_task/dream_task.js'
import {
  completeMainSessionTask,
  foregroundMainSessionTask,
  isMainSessionTask,
  killMainSessionTask,
  registerMainSessionTask,
} from '../../src/tasks/local_main_session_task.js'
import { isLocalShellTask } from '../../src/tasks/local_shell_task/guards.js'
import { killShellTasks } from '../../src/tasks/local_shell_task/kill_shell_tasks.js'
import {
  backgroundAll,
  backgroundExistingShellCommand,
  createLocalShellCommand,
  hasForegroundTasks,
  looksLikePrompt,
  registerForeground,
  spawnLocalShellTask,
  startStallWatchdog,
} from '../../src/tasks/local_shell_task/local_shell_task.js'
import { getPillLabel, pillNeedsCta } from '../../src/tasks/pill_label.js'
import { stopTask } from '../../src/tasks/stop_task.js'
import type { RemoteAgentTaskState, TaskState } from '../../src/tasks/types.js'
import type { ToolUseContext } from '../../src/tool.js'
import { TaskOutputTool } from '../../src/tools/task_output_tool/task_output_tool.js'
import { TaskStopTool } from '../../src/tools/task_stop_tool/task_stop_tool.js'
import type { LocalJsxCommandContext } from '../../src/types/command.js'
import {
  dequeueAll,
  getCommandQueue,
  resetCommandQueue,
} from '../../src/utilities/message_queue_manager.js'
import { drainSdkEvents } from '../../src/utilities/sdk_event_queue.js'
import {
  appendTaskOutput,
  cleanupTaskOutput,
  clearTaskOutputsForTesting,
  DiskTaskOutput,
  flushTaskOutput,
  getTaskOutput,
  getTaskOutputDelta,
  getTaskOutputPath,
  initTaskOutput,
  MAX_TASK_OUTPUT_BYTES,
  resetTaskOutputDirForTesting,
} from '../../src/utilities/task/disk_output.js'
import {
  notifyTaskTerminalOnce,
  registerTask,
} from '../../src/utilities/task/framework.js'
import { TaskOutput } from '../../src/utilities/task/task_output.js'

function createStreams(columns = 100, rows = 32): {
  stdout: PassThrough & { columns: number; rows: number; isTTY: boolean }
  stdin: PassThrough & { isTTY: boolean; setRawMode: () => void }
} {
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

async function waitUntil(
  predicate: () => boolean,
  timeoutMs = 5_000,
  intervalMs = 25,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) {
      return
    }
    await new Promise(resolve => setTimeout(resolve, intervalMs))
  }
  throw new Error(`Condition did not become true within ${timeoutMs}ms`)
}

describe('Phase 9.1 — Background Task Framework, DiskTaskOutput, LocalShellTask, DreamTask, Tools & /tasks UI', () => {
  let workDir: string

  beforeEach(() => {
    resetStateForTests()
    resetTaskOutputDirForTesting()
    resetCommandQueue()
    workDir = mkdtempSync(join(tmpdir(), 'copilot-p9-tasks-'))
    setOriginalCwd(workDir)
    setCwdState(workDir)
  })

  afterEach(async () => {
    await clearTaskOutputsForTesting()
    drainSdkEvents()
    resetTaskOutputDirForTesting()
    resetCommandQueue()
    resetStateForTests()
    try {
      rmSync(workDir, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 100,
      })
    } catch {
      // Best-effort temp cleanup on Windows if child process handle is still releasing
    }
  })

  test('generateTaskId produces prefixed 9-char base36 IDs for all TaskTypes with zero collisions', () => {
    const expectedPrefixes: Array<[TaskType, string]> = [
      ['local_bash', 'b'],
      ['local_agent', 'a'],
      ['remote_agent', 'r'],
      ['in_process_teammate', 't'],
      ['local_workflow', 'w'],
      ['monitor_mcp', 'm'],
      ['dream', 'd'],
    ]

    for (const [taskType, prefix] of expectedPrefixes) {
      const id = generateTaskId(taskType)
      expect(id.length).toBe(9)
      expect(id.startsWith(prefix)).toBe(true)
      expect(isValidTaskId(id)).toBe(true)
    }

    expect(isValidTaskId('b1234567')).toBe(false)
    expect(isValidTaskId('b123456789')).toBe(false)
    expect(isValidTaskId('B12345678')).toBe(false)
    expect(isValidTaskId('z12345678')).toBe(false)

    const seen = new Set<string>()
    for (let i = 0; i < 500; i++) {
      seen.add(generateTaskId('local_bash'))
    }
    expect(seen.size).toBe(500)
  })

  test('DiskTaskOutput enforces exclusive file creation (O_EXCL/wx), disk cap truncation, delta reads, and tail reads', async () => {
    expect(MAX_TASK_OUTPUT_BYTES).toBe(5 * 1024 * 1024 * 1024)

    const exclusiveId = generateTaskId('local_bash')
    const outPath = await initTaskOutput(exclusiveId)
    expect(existsSync(outPath)).toBe(true)

    // Pre-existing file at output path must be rejected by O_EXCL / 'wx'
    await expect(initTaskOutput(exclusiveId)).rejects.toThrow()

    // Incremental delta reads + bounded tail reads
    const streamId = generateTaskId('local_bash')
    await initTaskOutput(streamId)
    appendTaskOutput(streamId, 'alpha\nbeta\n')
    await flushTaskOutput(streamId)

    const delta1 = await getTaskOutputDelta(streamId, 0)
    expect(delta1.content).toBe('alpha\nbeta\n')
    expect(delta1.newOffset).toBeGreaterThan(0)

    appendTaskOutput(streamId, 'gamma\ndelta\n')
    await flushTaskOutput(streamId)

    const delta2 = await getTaskOutputDelta(streamId, delta1.newOffset)
    expect(delta2.content).toBe('gamma\ndelta\n')

    const tail = await getTaskOutput(streamId, 8)
    expect(tail).toContain('of earlier output omitted')
    expect(tail).toContain('delta\n')

    // Custom maxBytes cap enforcement
    const cappedId = generateTaskId('local_bash')
    await initTaskOutput(cappedId)
    const writer = new DiskTaskOutput(cappedId, 32)
    writer.append('0123456789abcdef')
    expect(writer.isCapped).toBe(false)
    writer.append('0123456789abcdef-overflow-payload')
    expect(writer.isCapped).toBe(true)
    writer.append('ignored-after-cap')
    await writer.flush()

    const cappedContent = await getTaskOutput(cappedId)
    expect(cappedContent).toContain('0123456789abcdef')
    expect(cappedContent).toContain(
      '[output truncated: exceeded 5GB disk cap]',
    )
    expect(cappedContent).not.toContain('ignored-after-cap')

    await cleanupTaskOutput(exclusiveId)
    await cleanupTaskOutput(streamId)
    await cleanupTaskOutput(cappedId)
    expect(existsSync(outPath)).toBe(false)
  })

  test('TaskOutput supports pipe mode with automatic disk spill and stdoutToFile tail-polling mode', async () => {
    // 1. Pipe mode with automatic spill past maxMemory (64 bytes)
    const pipeTaskId = generateTaskId('local_bash')
    await initTaskOutput(pipeTaskId)
    const progressUpdates: number[] = []
    const pipeOut = new TaskOutput(
      pipeTaskId,
      (_last, _all, _lines, totalBytes) => {
        progressUpdates.push(totalBytes)
      },
      false,
      64,
    )

    pipeOut.writeStdout('line-zero\nline-one\n')
    expect(pipeOut.isOverflowed).toBe(false)
    expect(await pipeOut.getStdout()).toBe('line-zero\nline-one\n')

    pipeOut.writeStdout('x'.repeat(120) + '\n')
    pipeOut.writeStderr('warn-msg\n')
    expect(pipeOut.isOverflowed).toBe(true)
    await pipeOut.flush()

    const spilledStdout = await pipeOut.getStdout()
    expect(spilledStdout).toContain('Full output saved to:')
    const spilledDiskContent = await getTaskOutput(pipeTaskId)
    expect(spilledDiskContent).toContain('line-one')
    expect(spilledDiskContent).toContain('[stderr] warn-msg')
    expect(progressUpdates.length).toBeGreaterThan(0)
    pipeOut.clear()

    // 2. File mode (stdoutToFile = true) + pollFileTailOnce
    const fileTaskId = generateTaskId('local_bash')
    const filePath = await initTaskOutput(fileTaskId)
    let polledTail = ''
    const fileOut = new TaskOutput(
      fileTaskId,
      lastLines => {
        polledTail = lastLines
      },
      true,
    )
    writeFileSync(filePath, 'first\nsecond\nthird\n', 'utf8')
    fileOut.pollFileTailOnce()
    await waitUntil(() => polledTail.includes('third'))
    expect(await fileOut.getStdout()).toContain('first\nsecond\nthird')
    fileOut.clear()
  })

  test('LocalShellTask spawns shell commands, supports TaskOutputTool (blocking & non-blocking), and deduplicates <task-notification>', async () => {
    const store = createAppStateStore()
    const abortController = new AbortController()

    expect(getTaskByType('local_bash')?.name).toBe('LocalShellTask')
    expect(getTaskByType('dream')?.name).toBe('DreamTask')
    expect(getAllTasks().length).toBeGreaterThanOrEqual(2)

    const toolContext: ToolUseContext = {
      abortController,
      messages: [],
      getAppState: () => store.getState(),
      setAppState: store.setState,
    }

    // Missing task validation
    const invalidCheck = await TaskOutputTool.validateInput!(
      { task_id: 'b00000000', block: false, timeout: 1_000 },
      toolContext,
    )
    expect(invalidCheck.result).toBe(false)

    // Spawn a shell command that prints an initial line, sleeps briefly, then finishes
    const handle = await spawnLocalShellTask(
      {
        command: 'echo phase9-hello && sleep 0.25 && echo phase9-done',
        description: 'echo phase9 markers',
        cwd: workDir,
        toolUseId: 'tu-shell-1',
      },
      {
        abortController,
        getAppState: () => store.getState(),
        setAppState: store.setState,
      },
    )

    const initialTask = store.getState().tasks[handle.taskId]
    expect(isLocalShellTask(initialTask)).toBe(true)
    expect(initialTask?.status).toBe('running')

    // Non-blocking TaskOutputTool while still running -> 'not_ready'
    const nonBlockingRunning = await TaskOutputTool.call(
      { task_id: handle.taskId, block: false, timeout: 1_000 },
      toolContext,
      undefined,
      undefined,
    )
    expect(nonBlockingRunning.data.retrieval_status).toBe('not_ready')

    // Blocking TaskOutputTool waits for completion -> 'success'
    const blockingCompleted = await TaskOutputTool.call(
      { task_id: handle.taskId, block: true, timeout: 5_000 },
      toolContext,
      undefined,
      undefined,
    )
    expect(blockingCompleted.data.retrieval_status).toBe('success')
    expect(blockingCompleted.data.task?.status).toBe('completed')
    expect(blockingCompleted.data.task?.exitCode).toBe(0)
    expect(blockingCompleted.data.task?.output).toContain('phase9-hello')
    expect(blockingCompleted.data.task?.output).toContain('phase9-done')

    // Verify deduplicated <task-notification>: repeated notifyTaskTerminalOnce calls enqueue at most 1 notification
    notifyTaskTerminalOnce({
      taskId: handle.taskId,
      taskType: 'local_bash',
      status: 'completed',
      description: 'echo phase9 markers',
      summary: 'duplicate attempt',
      setAppState: store.setState,
    })

    const notifications = dequeueAll().filter(item =>
      String(item.value).includes(`<task-id>${handle.taskId}</task-id>`),
    )
    expect(notifications.length).toBeLessThanOrEqual(1)
  })

  test('Foreground shell backgrounding (Ctrl+B), stalled-interactive prompt detection, TaskStopTool (task_id & shell_id), and stopTask fallback', async () => {
    const store = createAppStateStore()

    // 1. Prompt heuristic + stall watchdog notification
    expect(looksLikePrompt('Enter password: ')).toBe(true)
    expect(looksLikePrompt('Proceed with installation? [y/N]')).toBe(true)
    expect(looksLikePrompt('Compiling 42 modules...')).toBe(false)

    const stallTaskId = generateTaskId('local_bash')
    const stallPath = await initTaskOutput(stallTaskId)
    writeFileSync(stallPath, 'Connecting...\nPassword: ', 'utf8')
    const cancelWatchdog = startStallWatchdog(
      stallTaskId,
      'ssh deploy',
      'bash',
      'tu-stall-1',
      undefined,
      { checkIntervalMs: 20, thresholdMs: 40 },
    )
    await waitUntil(() =>
      getCommandQueue().some(item =>
        String(item.value).includes(
          'appears to be waiting for interactive input',
        ),
      ),
    )
    cancelWatchdog()
    resetCommandQueue()

    // 2. Register foreground shell -> promote via backgroundAll -> stop via TaskStopTool (shell_id alias)
    const fgCmd = createLocalShellCommand('sleep 10', { cwd: workDir })
    const fgTaskId = registerForeground(
      {
        command: 'sleep 10',
        description: 'long foreground worker',
        shellCommand: fgCmd,
      },
      store.setState,
    )
    expect(hasForegroundTasks(store.getState())).toBe(true)

    backgroundAll(() => store.getState(), store.setState)
    expect(hasForegroundTasks(store.getState())).toBe(false)
    const promoted = store.getState().tasks[fgTaskId]
    expect(isLocalShellTask(promoted) && promoted.isBackgrounded).toBe(true)

    // Blocking TaskOutputTool with short timeout returns 'timeout' while still running
    const toolContext: ToolUseContext = {
      abortController: new AbortController(),
      messages: [],
      getAppState: () => store.getState(),
      setAppState: store.setState,
    }
    const timedOut = await TaskOutputTool.call(
      { task_id: fgTaskId, block: true, timeout: 60 },
      toolContext,
      undefined,
      undefined,
    )
    expect(timedOut.data.retrieval_status).toBe('timeout')

    // Stop via legacy shell_id input on TaskStopTool
    expect(TaskStopTool.aliases).toContain('KillShell')
    const stopRes = await TaskStopTool.call(
      { shell_id: fgTaskId },
      toolContext,
      undefined,
      undefined,
    )
    expect(stopRes.data.task_id).toBe(fgTaskId)
    expect(store.getState().tasks[fgTaskId]?.status).toBe('killed')
    const killedExecRes = await fgCmd.result
    expect(killedExecRes.interrupted).toBe(true)

    // Verify backgroundExistingShellCommand on a second short command
    const bgCmd = createLocalShellCommand('echo bg-ok', {
      cwd: workDir,
    })
    const bgId = bgCmd.taskOutput.taskId
    expect(
      backgroundExistingShellCommand(
        bgId,
        bgCmd,
        'short promoted command',
        store.setState,
      ),
    ).toBe(true)
    await waitUntil(
      () => store.getState().tasks[bgId]?.status === 'completed',
    )

    // 3. stopTask fallback to abortController.abort() for unregistered task types (remote_agent)
    const remoteAbort = new AbortController()
    const remoteId = generateTaskId('remote_agent')
    const remoteTask: RemoteAgentTaskState = {
      ...createTaskStateBase(remoteId, 'remote_agent', 'cloud build'),
      type: 'remote_agent',
      status: 'running',
      remoteTaskType: 'remote-agent',
      sessionId: 'sess-123',
      command: 'npm test',
      title: 'Cloud test run',
      todoList: [],
      log: [],
      abortController: remoteAbort,
    }
    registerTask(remoteTask, store.setState)

    await stopTask(remoteId, () => store.getState(), store.setState)
    expect(remoteAbort.signal.aborted).toBe(true)
    expect(store.getState().tasks[remoteId]?.status).toBe('killed')

    // Also test registerTaskHandler extensibility
    let customKilledId: string | null = null
    registerTaskHandler({
      name: 'CustomMonitorTask',
      type: 'monitor_mcp',
      async kill(id, setAppState) {
        customKilledId = id
        setAppState(prev => ({
          ...prev,
          tasks: {
            ...prev.tasks,
            [id]: { ...prev.tasks[id]!, status: 'killed' },
          },
        }))
      },
    })
    const monitorId = generateTaskId('monitor_mcp')
    registerTask(
      {
        ...createTaskStateBase(monitorId, 'monitor_mcp', 'mcp watcher'),
        type: 'monitor_mcp',
        status: 'running',
        command: 'watch-events',
      },
      store.setState,
    )
    await stopTask(monitorId, () => store.getState(), store.setState)
    expect(customKilledId as string | null).toBe(monitorId)

    // LocalMainSessionTask register -> foreground -> complete -> kill
    const mainReg = registerMainSessionTask('Refactor module', store.setState)
    expect(isMainSessionTask(store.getState().tasks[mainReg.taskId])).toBe(true)
    foregroundMainSessionTask(mainReg.taskId, store.setState)
    expect(store.getState().foregroundedTaskId).toBe(mainReg.taskId)
    completeMainSessionTask(mainReg.taskId, true, store.setState)
    expect(store.getState().tasks[mainReg.taskId]?.status).toBe('completed')

    const mainReg2 = registerMainSessionTask('Second bg turn', store.setState)
    killMainSessionTask(mainReg2.taskId, store.setState)
    expect(mainReg2.abortSignal.aborted).toBe(true)
    expect(store.getState().tasks[mainReg2.taskId]?.status).toBe('killed')

    killShellTasks(() => store.getState(), store.setState)
  })

  test('DreamTask lifecycle updates phase/turns/filesTouched and rolls back .consolidate-lock on kill', async () => {
    const store = createAppStateStore()
    const memDir = join(workDir, 'auto-memory')
    mkdirSync(memDir, { recursive: true })

    // 1. Successful DreamTask run updates phase -> 'updating', records filesTouched, and retains lock mtime
    const successHandle = await spawnDreamTask({
      setAppState: store.setState,
      memoryDir: memDir,
      sessionsReviewed: ['sess-a', 'sess-b'],
      runner: async ctx => {
        ctx.reportTurn({ text: 'Consolidating notes', toolUseCount: 2 }, [
          join(memDir, 'MEMORY.md'),
        ])
      },
    })
    expect(successHandle).not.toBeNull()
    const dreamRes = await successHandle!.done
    expect(dreamRes.ran).toBe(true)
    expect(dreamRes.reason).toBe('completed')

    const completedDream = store.getState().tasks[successHandle!.taskId]
    expect(isDreamTask(completedDream)).toBe(true)
    if (isDreamTask(completedDream)) {
      expect(completedDream.status).toBe('completed')
      expect(completedDream.phase).toBe('updating')
      expect(completedDream.filesTouched).toContain(join(memDir, 'MEMORY.md'))
      expect(completedDream.sessionsReviewed).toEqual(['sess-a', 'sess-b'])
    }
    const consolidatedMtime = await readLastConsolidatedAt(memDir)
    expect(consolidatedMtime).toBeGreaterThan(0)

    // 2. Killing an in-flight DreamTask rolls back .consolidate-lock to priorMtime (0 -> unlinked)
    const killMemDir = join(workDir, 'auto-memory-kill')
    mkdirSync(killMemDir, { recursive: true })

    let runnerAborted = false
    const killHandle = await spawnDreamTask({
      setAppState: store.setState,
      memoryDir: killMemDir,
      sessionsReviewed: ['sess-c'],
      runner: async ctx => {
        ctx.reportTurn({ text: 'Reviewing session c', toolUseCount: 1 })
        await new Promise<void>(resolve => {
          ctx.abortSignal.addEventListener(
            'abort',
            () => {
              runnerAborted = true
              resolve()
            },
            { once: true },
          )
        })
      },
    })
    expect(killHandle).not.toBeNull()
    expect(await readLastConsolidatedAt(killMemDir)).toBeGreaterThan(0)

    await DreamTask.kill(killHandle!.taskId, store.setState)
    const abortedResult = await killHandle!.done
    expect(runnerAborted).toBe(true)
    expect(abortedResult.reason).toBe('failed')
    expect(store.getState().tasks[killHandle!.taskId]?.status).toBe('killed')
    // Lock rolled back to 0 (unlinked)
    expect(await readLastConsolidatedAt(killMemDir)).toBe(0)
  })

  test('getPillLabel, <BackgroundTaskStatus>, <BackgroundTasksDialog>, <TaskListV2>, and /tasks command render cleanly in Ink', async () => {
    const store = createAppStateStore()

    const shellA: TaskState = {
      ...createTaskStateBase('b11111111', 'local_bash', 'npm run build'),
      type: 'local_bash',
      status: 'running',
      command: 'npm run build',
      completionStatusSentInAttachment: false,
      shellCommand: null,
      lastReportedTotalLines: 0,
      isBackgrounded: true,
      kind: 'bash',
    }
    const dreamB: TaskState = {
      ...createTaskStateBase('d22222222', 'dream', 'dreaming'),
      type: 'dream',
      status: 'running',
      phase: 'updating',
      sessionsReviewing: 2,
      sessionsReviewed: ['s1', 's2'],
      filesTouched: ['MEMORY.md'],
      turns: [{ text: 'Updated project conventions', toolUseCount: 1 }],
      priorMtime: 0,
    }

    expect(getPillLabel([shellA])).toBe('1 shell')
    expect(getPillLabel([dreamB])).toBe('dreaming')
    expect(getPillLabel([shellA, dreamB])).toBe('2 background tasks')
    expect(pillNeedsCta([shellA])).toBe(false)

    registerTask(shellA, store.setState)
    registerTask(dreamB, store.setState)

    // 1. Render <BackgroundTaskStatus> + <TaskListV2>
    const statusStreams = createStreams()
    const statusInst = render(
      <App store={store}>
        <BackgroundTaskStatus />
        <TaskListV2
          isStandalone
          tasks={[
            { id: '1', subject: 'Set up foundation', status: 'completed' },
            {
              id: '2',
              subject: 'Wire shell tasks',
              status: 'in_progress',
              owner: 'alice',
            },
            {
              id: '3',
              subject: 'Final verification',
              status: 'pending',
              blockedBy: ['2'],
            },
          ]}
        />
      </App>,
      statusStreams,
    )
    statusInst.flush()
    const statusScreen = statusInst.ink.getPlainScreenLines().join('\n')
    expect(statusScreen).toContain('2 background tasks')
    expect(statusScreen).toContain('Tasks (1/3 done)')
    expect(statusScreen).toContain('Wire shell tasks')
    expect(statusScreen).toContain('[blocked by #2]')
    statusInst.unmount()

    // 2. Load /tasks command and render <BackgroundTasksDialog>
    expect(tasksCommand.type).toBe('local-jsx')
    expect(tasksCommand.aliases).toContain('bashes')
    if (tasksCommand.type !== 'local-jsx' || !tasksCommand.load) {
      throw new Error('Expected local-jsx tasksCommand with loader')
    }
    const mod = await tasksCommand.load()

    let doneMessage: string | undefined
    const cmdContext = {
      abortController: new AbortController(),
      messages: [],
      getAppState: () => store.getState(),
      setAppState: store.setState,
      setMessages: () => {},
      options: {
        ideInstallationStatus: null,
        theme: 'dark' as const,
      },
      onChangeApiKey: () => {},
    } satisfies ToolUseContext & LocalJsxCommandContext

    const dialogNode = await mod.call(
      (msg?: string) => {
        doneMessage = msg
      },
      cmdContext,
      '',
    )

    const dialogStreams = createStreams()
    const dialogInst = render(
      <App store={store}>{dialogNode}</App>,
      dialogStreams,
    )
    dialogInst.flush()
    const dialogScreen = dialogInst.ink.getPlainScreenLines().join('\n')
    expect(dialogScreen).toContain('Background tasks')
    expect(dialogScreen).toContain('2 active')
    expect(dialogScreen).toContain('Shells (1)')
    expect(dialogScreen).toContain('Memory (1)')
    expect(dialogScreen).toContain('npm run build')
    expect(dialogScreen).toContain('Dreaming')

    // Press Escape (wait for escape chord timeout) to dismiss
    dialogStreams.stdin.write('\x1b')
    await new Promise(resolve => setTimeout(resolve, 80))
    dialogInst.flush()
    expect(doneMessage).toBe('Background tasks dialog dismissed')
    dialogInst.unmount()

    // 3. Single-task auto-detail view in <BackgroundTasksDialog>
    const singleStore = createAppStateStore()
    registerTask(dreamB, singleStore.setState)
    const singleStreams = createStreams()
    const singleInst = render(
      <App store={singleStore}>
        <BackgroundTasksDialog onDone={() => {}} />
      </App>,
      singleStreams,
    )
    singleInst.flush()
    const singleScreen = singleInst.ink.getPlainScreenLines().join('\n')
    expect(singleScreen).toContain('Dreaming')
    expect(singleScreen).toContain('updating memory')
    expect(singleScreen).toContain('2 sessions reviewed')
    expect(singleScreen).toContain('Updated project conventions')
    expect(singleScreen).toContain('MEMORY.md')
    singleInst.unmount()
  })
})
