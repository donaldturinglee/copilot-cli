/**
 * `LocalShellTask` (`local_bash`) — spawns and manages foreground/background
 * shell processes backed by `TaskOutput` + `DiskTaskOutput`, 45s stalled-interactive
 * prompt detection (`looksLikePrompt`), `tree-kill` process-tree cleanup, and
 * atomically deduplicated `<task-notification>` delivery via `notifyTaskTerminalOnce`.
 */

import { spawn } from 'child_process'
import { existsSync } from 'fs'
import { stat } from 'fs/promises'
import { tmpdir } from 'os'
import treeKill from 'tree-kill'
import {
  OUTPUT_FILE_TAG,
  SUMMARY_TAG,
  TASK_ID_TAG,
  TASK_NOTIFICATION_TAG,
  TOOL_USE_ID_TAG,
} from '../../constants/xml.js'
import {
  type AppState,
  IDLE_SPECULATION_STATE,
} from '../../state/app_state_store.js'
import {
  createTaskStateBase,
  generateTaskId,
  type LocalShellSpawnInput,
  type SetAppState,
  type Task,
  type TaskContext,
  type TaskHandle,
} from '../../task.js'
import type { AgentId } from '../../types/ids.js'
import { createChildAbortController } from '../../utilities/abort_controller.js'
import { registerCleanup } from '../../utilities/cleanup_registry.js'
import { getCwd } from '../../utilities/cwd.js'
import { tailFile } from '../../utilities/fs_operations.js'
import { logError } from '../../utilities/log.js'
import { enqueuePendingNotification } from '../../utilities/message_queue_manager.js'
import { whichSync } from '../../utilities/which.js'
import {
  appendTaskOutput,
  evictTaskOutput,
  flushTaskOutput,
  getTaskOutputPath,
  initTaskOutput,
} from '../../utilities/task/disk_output.js'
import {
  notifyTaskTerminalOnce,
  registerTask,
  updateTaskState,
} from '../../utilities/task/framework.js'
import {
  TaskOutput,
  type TaskOutputProgressCallback,
} from '../../utilities/task/task_output.js'
import { escapeXml } from '../../utilities/xml.js'
import { isMainSessionTask } from '../local_main_session_task.js'
import { isLocalAgentTask, type LocalAgentTaskState } from '../types.js'
import {
  type BashTaskKind,
  isLocalShellTask,
  type LocalShellCommandHandle,
  type LocalShellExecResult,
  type LocalShellTaskState,
} from './guards.js'
import {
  killShellTask,
  killShellTasks,
  killShellTasksForAgent,
  killTask,
} from './kill_shell_tasks.js'

export {
  isLocalShellTask,
  killShellTask,
  killShellTasks,
  killShellTasksForAgent,
  killTask,
  type BashTaskKind,
  type LocalShellCommandHandle,
  type LocalShellExecResult,
  type LocalShellTaskState,
}

/** Prefix that identifies a `LocalShellTask` summary to UI collapse transforms. */
export const BACKGROUND_BASH_SUMMARY_PREFIX = 'Background command '

export const STALL_CHECK_INTERVAL_MS = 5_000
export const STALL_THRESHOLD_MS = 45_000
const STALL_TAIL_BYTES = 1024

const PROMPT_PATTERNS: readonly RegExp[] = [
  /\(y\/n\)/i,
  /\[y\/n\]/i,
  /\(yes\/no\)/i,
  /\b(?:Do you|Would you|Shall I|Are you sure|Ready to)\b.*\? *$/i,
  /Press (any key|Enter)/i,
  /Continue\?/i,
  /Overwrite\?/i,
  /(?:password|passphrase)\s*:\s*$/i,
]

export function looksLikePrompt(tail: string): boolean {
  const lastLine = tail.trimEnd().split('\n').pop() ?? ''
  return PROMPT_PATTERNS.some(pattern => pattern.test(lastLine))
}

export interface StallWatchdogTiming {
  checkIntervalMs?: number
  thresholdMs?: number
}

/**
 * Watches `taskId`'s output file and enqueues a one-shot statusless
 * `<task-notification>` if output growth stalls for 45s while the last line
 * matches an interactive prompt pattern.
 */
export function startStallWatchdog(
  taskId: string,
  description: string,
  kind: BashTaskKind | undefined,
  toolUseId?: string,
  agentId?: AgentId,
  timing?: StallWatchdogTiming,
): () => void {
  if (kind === 'monitor') {
    return () => {}
  }

  const checkIntervalMs = timing?.checkIntervalMs ?? STALL_CHECK_INTERVAL_MS
  const thresholdMs = timing?.thresholdMs ?? STALL_THRESHOLD_MS
  const outputPath = getTaskOutputPath(taskId)
  let lastSize = 0
  let lastGrowth = Date.now()
  let cancelled = false

  const timer = setInterval(() => {
    void stat(outputPath).then(
      s => {
        if (cancelled) {
          return
        }
        if (s.size > lastSize) {
          lastSize = s.size
          lastGrowth = Date.now()
          return
        }
        if (Date.now() - lastGrowth < thresholdMs) {
          return
        }
        void tailFile(outputPath, STALL_TAIL_BYTES).then(
          ({ content }) => {
            if (cancelled) {
              return
            }
            if (!looksLikePrompt(content)) {
              lastGrowth = Date.now()
              return
            }
            cancelled = true
            clearInterval(timer)
            const toolUseIdLine = toolUseId
              ? `\n<${TOOL_USE_ID_TAG}>${toolUseId}</${TOOL_USE_ID_TAG}>`
              : ''
            const summary = `${BACKGROUND_BASH_SUMMARY_PREFIX}"${description}" appears to be waiting for interactive input`
            const message = `<${TASK_NOTIFICATION_TAG}>
<${TASK_ID_TAG}>${taskId}</${TASK_ID_TAG}>${toolUseIdLine}
<${OUTPUT_FILE_TAG}>${outputPath}</${OUTPUT_FILE_TAG}>
<${SUMMARY_TAG}>${escapeXml(summary)}</${SUMMARY_TAG}>
</${TASK_NOTIFICATION_TAG}>
Last output:
${content.trimEnd()}

The command is likely blocked on an interactive prompt. Kill this task and re-run with piped input (e.g., \`echo y | command\`) or a non-interactive flag if one exists.`
            enqueuePendingNotification({
              value: message,
              mode: 'task-notification',
              priority: 'next',
              agentId,
            })
          },
          () => {
            // Output file may be unreadable transiently
          },
        )
      },
      () => {
        // Output file may not exist yet
      },
    )
  }, checkIntervalMs)
  timer.unref()

  return () => {
    cancelled = true
    clearInterval(timer)
  }
}

function abortActiveSpeculation(setAppState: SetAppState): void {
  setAppState(prev => {
    if (prev.speculation.status !== 'active') {
      return prev
    }
    prev.speculation.abort()
    return {
      ...prev,
      speculation: IDLE_SPECULATION_STATE,
    }
  })
}

function buildShellSummary(
  description: string,
  status: 'completed' | 'failed' | 'killed',
  exitCode: number | undefined,
  kind: BashTaskKind = 'bash',
): string {
  if (kind === 'monitor') {
    switch (status) {
      case 'completed':
        return `Monitor "${description}" stream ended`
      case 'failed':
        return `Monitor "${description}" script failed${exitCode !== undefined ? ` (exit ${exitCode})` : ''}`
      case 'killed':
        return `Monitor "${description}" stopped`
    }
  }
  switch (status) {
    case 'completed':
      return `${BACKGROUND_BASH_SUMMARY_PREFIX}"${description}" completed${exitCode !== undefined ? ` (exit code ${exitCode})` : ''}`
    case 'failed':
      return `${BACKGROUND_BASH_SUMMARY_PREFIX}"${description}" failed${exitCode !== undefined ? ` with exit code ${exitCode}` : ''}`
    case 'killed':
      return `${BACKGROUND_BASH_SUMMARY_PREFIX}"${description}" was stopped`
  }
}

function enqueueShellNotification(
  taskId: string,
  description: string,
  status: 'completed' | 'failed' | 'killed',
  exitCode: number | undefined,
  setAppState: SetAppState,
  toolUseId?: string,
  kind: BashTaskKind = 'bash',
): void {
  abortActiveSpeculation(setAppState)
  const summary = buildShellSummary(description, status, exitCode, kind)
  notifyTaskTerminalOnce({
    taskId,
    taskType: 'local_bash',
    status,
    description,
    summary: escapeXml(summary),
    toolUseId,
    outputFile: getTaskOutputPath(taskId),
    setAppState,
  })
}

export interface CreateLocalShellCommandOptions {
  taskId?: string
  cwd?: string
  env?: Record<string, string | undefined>
  timeoutMs?: number
  abortSignal?: AbortSignal
  onProgress?: TaskOutputProgressCallback | null
}

const WINDOWS_GIT_BASH_PATHS = [
  'C:\\Program Files\\Git\\bin\\bash.exe',
  'C:\\Program Files\\Git\\usr\\bin\\bash.exe',
  'C:\\Program Files (x86)\\Git\\bin\\bash.exe',
]

function resolveSuitableBash(): string | null {
  const envShell = process.env.CLAUDE_CODE_SHELL
  if (envShell && existsSync(envShell)) {
    return envShell
  }
  if (process.platform === 'win32') {
    for (const candidate of WINDOWS_GIT_BASH_PATHS) {
      if (existsSync(candidate)) {
        return candidate
      }
    }
    return null
  }
  return whichSync('bash') ?? (existsSync('/bin/sh') ? '/bin/sh' : null)
}

function resolveWorkingDir(preferredCwd?: string): string {
  if (preferredCwd && existsSync(preferredCwd)) {
    return preferredCwd
  }
  try {
    const current = getCwd()
    if (existsSync(current)) {
      return current
    }
  } catch {
    // Fall back to process.cwd / tmpdir
  }
  try {
    const procCwd = process.cwd()
    if (existsSync(procCwd)) {
      return procCwd
    }
  } catch {
    // Fall back to tmpdir
  }
  return tmpdir()
}

function resolveShellInvocation(command: string): {
  executable: string
  args: string[]
} {
  const bashPath = resolveSuitableBash()
  if (bashPath) {
    return { executable: bashPath, args: ['-c', command] }
  }
  if (process.platform === 'win32') {
    const comspec = process.env.ComSpec || 'cmd.exe'
    return { executable: comspec, args: ['/d', '/s', '/c', command] }
  }
  return { executable: '/bin/sh', args: ['-c', command] }
}

/**
 * Spawns a managed child process backed by `TaskOutput` and `DiskTaskOutput`,
 * with `tree-kill` process-tree termination on kill, timeout, or abort.
 */
export function createLocalShellCommand(
  command: string,
  options?: CreateLocalShellCommandOptions,
): LocalShellCommandHandle {
  const taskId = options?.taskId ?? generateTaskId('local_bash')
  const taskOutput = new TaskOutput(taskId, options?.onProgress ?? null, false)
  const cwd = resolveWorkingDir(options?.cwd)
  const { executable, args } = resolveShellInvocation(command)

  const initReady = initTaskOutput(taskId).catch(() => getTaskOutputPath(taskId))
  let diskWriteChain: Promise<unknown> = initReady

  const queueDiskAppend = (text: string): void => {
    if (!text) {
      return
    }
    diskWriteChain = diskWriteChain.then(() => {
      if (!taskOutput.isOverflowed) {
        appendTaskOutput(taskId, text)
      }
    })
  }

  const child = spawn(executable, args, {
    cwd,
    env: {
      ...process.env,
      ...(options?.env ?? {}),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    detached: process.platform !== 'win32',
  })

  let currentStatus: 'running' | 'backgrounded' | 'completed' | 'killed' =
    'running'
  let interrupted = false
  let timeoutHandle: ReturnType<typeof setTimeout> | null = null

  const terminateTree = (): void => {
    if (currentStatus === 'completed' || currentStatus === 'killed') {
      return
    }
    interrupted = true
    currentStatus = 'killed'
    const pid = child.pid
    if (pid !== undefined && pid > 0) {
      treeKill(pid, 'SIGKILL', err => {
        if (err) {
          try {
            child.kill('SIGKILL')
          } catch {
            // Process already exited
          }
        }
      })
    } else {
      try {
        child.kill('SIGKILL')
      } catch {
        // Process already exited
      }
    }
  }

  if (options?.timeoutMs && options.timeoutMs > 0) {
    timeoutHandle = setTimeout(() => {
      terminateTree()
    }, options.timeoutMs)
    timeoutHandle.unref()
  }

  const onAbort = (): void => {
    if (currentStatus !== 'backgrounded') {
      terminateTree()
    }
  }

  if (options?.abortSignal) {
    if (options.abortSignal.aborted) {
      terminateTree()
    } else {
      options.abortSignal.addEventListener('abort', onAbort, { once: true })
    }
  }

  child.stdout?.setEncoding('utf8')
  child.stderr?.setEncoding('utf8')

  child.stdout?.on('data', (chunk: string) => {
    taskOutput.writeStdout(chunk)
    queueDiskAppend(chunk)
  })

  child.stderr?.on('data', (chunk: string) => {
    taskOutput.writeStderr(chunk)
    queueDiskAppend(chunk)
  })

  const clearTimersAndListeners = (): void => {
    if (timeoutHandle) {
      clearTimeout(timeoutHandle)
      timeoutHandle = null
    }
    options?.abortSignal?.removeEventListener('abort', onAbort)
  }

  const result = new Promise<LocalShellExecResult>(resolve => {
    let settled = false
    const finalize = async (
      exitCode: number | null,
      signal: NodeJS.Signals | null,
      spawnErr?: Error,
    ): Promise<void> => {
      if (settled) {
        return
      }
      settled = true
      clearTimersAndListeners()

      if (spawnErr) {
        const errMsg = `${spawnErr.message}\n`
        taskOutput.writeStderr(errMsg)
        queueDiskAppend(errMsg)
      }

      if (currentStatus !== 'killed') {
        currentStatus = 'completed'
      }

      await diskWriteChain.catch(() => {})
      await Promise.all([
        flushTaskOutput(taskId).catch(() => {}),
        taskOutput.flush().catch(() => {}),
      ])

      const stdout = await taskOutput.getStdout()
      const stderr = taskOutput.getStderr()
      const code =
        exitCode ?? (signal ? 143 : interrupted ? 137 : spawnErr ? 1 : 0)

      resolve({
        code,
        stdout,
        stderr,
        interrupted: interrupted || signal !== null,
      })
    }

    child.once('error', err => {
      void finalize(1, null, err)
    })

    child.once('close', (code, signal) => {
      void finalize(code, signal)
    })
  })

  return {
    taskOutput,
    get status() {
      return currentStatus
    },
    get pid() {
      return child.pid
    },
    result,
    background(_targetTaskId: string): boolean {
      if (currentStatus === 'completed' || currentStatus === 'killed') {
        return false
      }
      currentStatus = 'backgrounded'
      // Detach foreground abort listener so foreground turn completion does not kill background task
      options?.abortSignal?.removeEventListener('abort', onAbort)
      return true
    },
    kill(): void {
      terminateTree()
    },
    cleanup(): void {
      clearTimersAndListeners()
    },
  }
}

export const LocalShellTask: Task = {
  name: 'LocalShellTask',
  type: 'local_bash',
  async kill(taskId, setAppState) {
    killTask(taskId, setAppState)
  },
}

export type SpawnLocalShellTaskOptions = LocalShellSpawnInput & {
  shellCommand?: LocalShellCommandHandle
  cwd?: string
  env?: Record<string, string | undefined>
  stallTiming?: StallWatchdogTiming
}

/**
 * Spawns (or adopts an existing `shellCommand`) as a backgrounded `LocalShellTask`,
 * registering it in `AppState.tasks`, starting the 45s interactive-prompt stall
 * watchdog, and delivering a single `<task-notification>` on completion.
 */
export async function spawnLocalShellTask(
  input: SpawnLocalShellTaskOptions,
  context: TaskContext,
): Promise<TaskHandle> {
  const {
    command,
    description,
    timeout,
    toolUseId,
    agentId,
    kind,
    cwd,
    env,
    stallTiming,
  } = input
  const { setAppState, abortController: parentAbortController } = context
  const taskAbortController = createChildAbortController(parentAbortController)

  const shellCommand =
    input.shellCommand ??
    createLocalShellCommand(command, {
      cwd,
      env,
      timeoutMs: timeout,
      abortSignal: taskAbortController.signal,
    })

  const taskId = shellCommand.taskOutput.taskId
  const unregisterCleanup = registerCleanup(async () => {
    killTask(taskId, setAppState, { notify: false })
  })

  const taskState: LocalShellTaskState = {
    ...createTaskStateBase(taskId, 'local_bash', description, toolUseId),
    type: 'local_bash',
    status: 'running',
    command,
    completionStatusSentInAttachment: false,
    shellCommand,
    unregisterCleanup,
    lastReportedTotalLines: 0,
    isBackgrounded: true,
    agentId,
    kind,
    abortController: taskAbortController,
  }

  registerTask(taskState, setAppState)
  shellCommand.background(taskId)

  const cancelStallWatchdog = startStallWatchdog(
    taskId,
    description,
    kind,
    toolUseId,
    agentId,
    stallTiming,
  )

  void shellCommand.result.then(async result => {
    cancelStallWatchdog()
    await flushAndCleanup(shellCommand)
    let wasKilled = false
    let cleanupFn: (() => void) | undefined

    updateTaskState<LocalShellTaskState>(taskId, setAppState, task => {
      if (task.status === 'killed') {
        wasKilled = true
        return task
      }
      cleanupFn = task.unregisterCleanup
      return {
        ...task,
        status: result.code === 0 ? 'completed' : 'failed',
        result: {
          code: result.code,
          interrupted: result.interrupted,
        },
        shellCommand: null,
        abortController: undefined,
        unregisterCleanup: undefined,
        endTime: Date.now(),
      }
    })

    cleanupFn?.()
    enqueueShellNotification(
      taskId,
      description,
      wasKilled ? 'killed' : result.code === 0 ? 'completed' : 'failed',
      result.code,
      setAppState,
      toolUseId,
      kind,
    )
    void evictTaskOutput(taskId)
  })

  return {
    taskId,
    cleanup: () => {
      cancelStallWatchdog()
      unregisterCleanup()
    },
  }
}

export const spawnShellTask = spawnLocalShellTask

/**
 * Registers a running foreground shell command in `AppState.tasks` with
 * `isBackgrounded: false` so `Ctrl+B` or auto-background timers can promote it.
 */
export function registerForeground(
  input: LocalShellSpawnInput & { shellCommand: LocalShellCommandHandle },
  setAppState: SetAppState,
  toolUseId?: string,
): string {
  const { command, description, shellCommand, agentId, kind } = input
  const taskId = shellCommand.taskOutput.taskId
  const unregisterCleanup = registerCleanup(async () => {
    killTask(taskId, setAppState, { notify: false })
  })

  const taskState: LocalShellTaskState = {
    ...createTaskStateBase(
      taskId,
      'local_bash',
      description,
      toolUseId ?? input.toolUseId,
    ),
    type: 'local_bash',
    status: 'running',
    command,
    completionStatusSentInAttachment: false,
    shellCommand,
    unregisterCleanup,
    lastReportedTotalLines: 0,
    isBackgrounded: false,
    agentId,
    kind,
  }

  registerTask(taskState, setAppState)
  return taskId
}

/**
 * Promotes an already-registered foreground shell command (`isBackgrounded: false`)
 * or newly supplied `shellCommand` into a background `LocalShellTask` without
 * emitting a duplicate `task_started` SDK event when already registered.
 */
export function backgroundExistingShellCommand(
  taskId: string,
  shellCommand: LocalShellCommandHandle,
  description: string,
  setAppState: SetAppState,
  toolUseId?: string,
  options?: {
    command?: string
    agentId?: AgentId
    kind?: BashTaskKind
    stallTiming?: StallWatchdogTiming
  },
): boolean {
  if (!shellCommand.background(taskId)) {
    return false
  }

  let agentId: AgentId | undefined = options?.agentId
  let kind: BashTaskKind | undefined = options?.kind
  let foundExisting = false
  let alreadyBackgrounded = false

  setAppState(prev => {
    const prevTask = prev.tasks[taskId]
    if (isLocalShellTask(prevTask)) {
      foundExisting = true
      if (prevTask.isBackgrounded) {
        alreadyBackgrounded = true
        return prev
      }
      agentId = prevTask.agentId ?? agentId
      kind = prevTask.kind ?? kind
      return {
        ...prev,
        tasks: {
          ...prev.tasks,
          [taskId]: {
            ...prevTask,
            isBackgrounded: true,
          },
        },
      }
    }
    return prev
  })

  if (alreadyBackgrounded) {
    return false
  }

  if (!foundExisting) {
    const unregisterCleanup = registerCleanup(async () => {
      killTask(taskId, setAppState, { notify: false })
    })
    const freshState: LocalShellTaskState = {
      ...createTaskStateBase(taskId, 'local_bash', description, toolUseId),
      type: 'local_bash',
      status: 'running',
      command: options?.command ?? description,
      completionStatusSentInAttachment: false,
      shellCommand,
      unregisterCleanup,
      lastReportedTotalLines: 0,
      isBackgrounded: true,
      agentId,
      kind,
    }
    registerTask(freshState, setAppState)
  }

  const cancelStallWatchdog = startStallWatchdog(
    taskId,
    description,
    kind,
    toolUseId,
    agentId,
    options?.stallTiming,
  )

  void shellCommand.result.then(async result => {
    cancelStallWatchdog()
    await flushAndCleanup(shellCommand)
    let wasKilled = false
    let cleanupFn: (() => void) | undefined

    updateTaskState<LocalShellTaskState>(taskId, setAppState, t => {
      if (t.status === 'killed') {
        wasKilled = true
        return t
      }
      cleanupFn = t.unregisterCleanup
      return {
        ...t,
        status: result.code === 0 ? 'completed' : 'failed',
        result: {
          code: result.code,
          interrupted: result.interrupted,
        },
        shellCommand: null,
        abortController: undefined,
        unregisterCleanup: undefined,
        endTime: Date.now(),
      }
    })

    cleanupFn?.()
    const finalStatus = wasKilled
      ? 'killed'
      : result.code === 0
        ? 'completed'
        : 'failed'
    enqueueShellNotification(
      taskId,
      description,
      finalStatus,
      result.code,
      setAppState,
      toolUseId,
      kind,
    )
    void evictTaskOutput(taskId)
  })

  return true
}

export const backgroundExistingForegroundTask = backgroundExistingShellCommand

function backgroundForegroundShellById(
  taskId: string,
  getAppState: () => AppState,
  setAppState: SetAppState,
): boolean {
  const task = getAppState().tasks[taskId]
  if (!isLocalShellTask(task) || task.isBackgrounded || !task.shellCommand) {
    return false
  }
  return backgroundExistingShellCommand(
    taskId,
    task.shellCommand,
    task.description,
    setAppState,
    task.toolUseId,
    {
      command: task.command,
      agentId: task.agentId,
      kind: task.kind,
    },
  )
}

/**
 * Checks if any foreground shell or subagent tasks can be promoted to background
 * via `Ctrl+B`.
 */
export function hasForegroundTasks(state: AppState): boolean {
  return Object.values(state.tasks).some(task => {
    if (isLocalShellTask(task) && !task.isBackgrounded && task.shellCommand) {
      return true
    }
    if (
      isLocalAgentTask(task) &&
      !task.isBackgrounded &&
      !isMainSessionTask(task)
    ) {
      return true
    }
    return false
  })
}

/**
 * Promotes all currently foregrounded shell and subagent tasks into background tasks.
 */
export function backgroundAll(
  getAppState: () => AppState,
  setAppState: SetAppState,
): void {
  const state = getAppState()
  for (const [taskId, task] of Object.entries(state.tasks)) {
    if (isLocalShellTask(task) && !task.isBackgrounded && task.shellCommand) {
      backgroundForegroundShellById(taskId, getAppState, setAppState)
    } else if (
      isLocalAgentTask(task) &&
      !task.isBackgrounded &&
      !isMainSessionTask(task)
    ) {
      updateTaskState<LocalAgentTaskState>(taskId, setAppState, prev =>
        prev.isBackgrounded ? prev : { ...prev, isBackgrounded: true },
      )
    }
  }
}

/**
 * Marks `taskId` as already notified to suppress redundant `<task-notification>`
 * when backgrounding raced with foreground completion.
 */
export function markTaskNotified(
  taskId: string,
  setAppState: SetAppState,
): void {
  updateTaskState(taskId, setAppState, t =>
    t.notified ? t : { ...t, notified: true },
  )
}

/**
 * Removes a foreground-only registration when the command finishes before being
 * backgrounded.
 */
export function unregisterForeground(
  taskId: string,
  setAppState: SetAppState,
): void {
  let cleanupFn: (() => void) | undefined
  setAppState(prev => {
    const task = prev.tasks[taskId]
    if (!isLocalShellTask(task) || task.isBackgrounded) {
      return prev
    }
    cleanupFn = task.unregisterCleanup
    const nextTasks = { ...prev.tasks }
    delete nextTasks[taskId]
    return {
      ...prev,
      tasks: nextTasks,
    }
  })
  cleanupFn?.()
}

async function flushAndCleanup(
  shellCommand: LocalShellCommandHandle,
): Promise<void> {
  try {
    await flushTaskOutput(shellCommand.taskOutput.taskId)
    await shellCommand.taskOutput.flush()
    shellCommand.cleanup()
  } catch (error) {
    logError(error)
  }
}
