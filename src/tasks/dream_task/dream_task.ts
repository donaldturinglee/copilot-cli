/**
 * Background task implementation (`DreamTask` & `spawnDreamTask`) surfacing
 * Phase 7 `autoDream` memory consolidation (`phase`, `sessionsReviewed`,
 * `filesTouched`, live assistant `turns`) in the TUI footer pill and `/tasks`
 * dialog, with automatic `.consolidate-lock` rollback on kill or abort.
 */

import { getOriginalCwd, getSessionId } from '../../bootstrap/state.js'
import { getAutoMemPath } from '../../memdir/paths.js'
import type { QueryDeps } from '../../query/deps.js'
import { logEvent } from '../../services/analytics/index.js'
import type { AutoDreamExecutionResult } from '../../services/auto_dream/auto_dream.js'
import {
  listSessionsTouchedSince,
  readLastConsolidatedAt,
  rollbackConsolidationLock,
  tryAcquireConsolidationLock,
} from '../../services/auto_dream/consolidation_lock.js'
import { buildConsolidationPrompt } from '../../services/auto_dream/consolidation_prompt.js'
import type {
  AppendSystemMessageFn,
  ExtractMemoriesContext,
} from '../../services/extract_memories/extract_memories.js'
import {
  createTaskStateBase,
  generateTaskId,
  type SetAppState,
  type Task,
  type TaskHandle,
  type TaskStateBase,
} from '../../task.js'
import type { Message } from '../../types/message.js'
import {
  createAbortController,
  createChildAbortController,
} from '../../utilities/abort_controller.js'
import {
  createUserMessage,
  getAssistantMessageText,
} from '../../utilities/messages.js'
import { getProjectDir } from '../../utilities/session_storage.js'
import { registerTask, updateTaskState } from '../../utilities/task/framework.js'

const MAX_TURNS = 30
const DEFAULT_AUTO_DREAM_MAX_TURNS = 30

export type DreamTurn = {
  text: string
  toolUseCount: number
}

export type DreamPhase = 'starting' | 'updating'

type TaskStateFields = {
  [K in keyof TaskStateBase]: TaskStateBase[K]
}

export type DreamTaskState = TaskStateFields & {
  type: 'dream'
  phase: DreamPhase
  sessionsReviewing: number
  sessionsReviewed: string[]
  filesTouched: string[]
  turns: DreamTurn[]
  abortController?: AbortController
  priorMtime: number
  memoryDir?: string
}

export function isDreamTask(task: unknown): task is DreamTaskState {
  return (
    typeof task === 'object' &&
    task !== null &&
    'type' in task &&
    task.type === 'dream'
  )
}

export function registerDreamTask(
  setAppState: SetAppState,
  opts: {
    sessionsReviewing?: number
    sessionsReviewed?: string[]
    priorMtime: number
    abortController: AbortController
    memoryDir?: string
  },
): string {
  const id = generateTaskId('dream')
  const sessionsReviewed = opts.sessionsReviewed ? [...opts.sessionsReviewed] : []
  const sessionsReviewing = opts.sessionsReviewing ?? sessionsReviewed.length
  const task: DreamTaskState = {
    ...createTaskStateBase(id, 'dream', 'dreaming'),
    type: 'dream',
    status: 'running',
    phase: 'starting',
    sessionsReviewing,
    sessionsReviewed,
    filesTouched: [],
    turns: [],
    abortController: opts.abortController,
    priorMtime: opts.priorMtime,
    memoryDir: opts.memoryDir,
  }
  registerTask(task, setAppState)
  return id
}

export function addDreamTurn(
  taskId: string,
  turn: DreamTurn,
  touchedPaths: string[],
  setAppState: SetAppState,
): void {
  updateTaskState<DreamTaskState>(taskId, setAppState, task => {
    const seen = new Set(task.filesTouched)
    const newTouched = touchedPaths.filter(p => !seen.has(p) && Boolean(seen.add(p)))
    if (
      turn.text === '' &&
      turn.toolUseCount === 0 &&
      newTouched.length === 0
    ) {
      return task
    }
    return {
      ...task,
      phase: newTouched.length > 0 ? 'updating' : task.phase,
      filesTouched:
        newTouched.length > 0
          ? [...task.filesTouched, ...newTouched]
          : task.filesTouched,
      turns: task.turns.slice(-(MAX_TURNS - 1)).concat(turn),
    }
  })
}

export function completeDreamTask(
  taskId: string,
  setAppState: SetAppState,
  summary?: {
    filesTouched?: string[]
    sessionsReviewed?: string[]
  },
): void {
  updateTaskState<DreamTaskState>(taskId, setAppState, task => {
    const mergedFiles = summary?.filesTouched
      ? Array.from(new Set([...task.filesTouched, ...summary.filesTouched]))
      : task.filesTouched
    const mergedSessions = summary?.sessionsReviewed
      ? Array.from(new Set([...task.sessionsReviewed, ...summary.sessionsReviewed]))
      : task.sessionsReviewed
    return {
      ...task,
      status: 'completed',
      phase: mergedFiles.length > 0 ? 'updating' : task.phase,
      filesTouched: mergedFiles,
      sessionsReviewed: mergedSessions,
      sessionsReviewing: Math.max(task.sessionsReviewing, mergedSessions.length),
      endTime: Date.now(),
      notified: true,
      abortController: undefined,
    }
  })
}

export function failDreamTask(taskId: string, setAppState: SetAppState): void {
  updateTaskState<DreamTaskState>(taskId, setAppState, task => ({
    ...task,
    status: 'failed',
    endTime: Date.now(),
    notified: true,
    abortController: undefined,
  }))
}

export interface DreamRunnerContext {
  taskId: string
  abortSignal: AbortSignal
  memoryDir: string
  sessionsReviewed: string[]
  reportTurn: (turn: DreamTurn, touchedPaths?: string[]) => void
}

export interface SpawnDreamTaskOptions {
  setAppState: SetAppState
  memoryDir?: string
  transcriptDir?: string
  sessionsReviewed?: string[]
  priorMtime?: number
  parentAbortController?: AbortController
  extractContext?: ExtractMemoriesContext
  appendSystemMessage?: AppendSystemMessageFn
  deps?: QueryDeps
  runner?: (ctx: DreamRunnerContext) => Promise<{
    filesTouched?: string[]
    sessionsReviewed?: string[]
  } | void>
}

export interface DreamTaskHandle extends TaskHandle {
  abortController: AbortController
  done: Promise<AutoDreamExecutionResult>
}

function extractTurnFromMessage(message: Message): {
  turn: DreamTurn
  touchedPaths: string[]
} | null {
  if (message.type !== 'assistant') {
    return null
  }
  const text = getAssistantMessageText(message).trim()
  let toolUseCount = 0
  const touchedPaths: string[] = []
  for (const block of message.message.content) {
    if (block.type === 'tool_use') {
      toolUseCount++
      if (
        (block.name === 'Edit' || block.name === 'Write') &&
        block.input &&
        typeof block.input === 'object' &&
        typeof (block.input as { file_path?: unknown }).file_path === 'string'
      ) {
        touchedPaths.push((block.input as { file_path: string }).file_path)
      }
    }
  }
  return {
    turn: { text, toolUseCount },
    touchedPaths,
  }
}

/**
 * Acquires `.consolidate-lock` (unless `priorMtime` is supplied), registers a
 * running `DreamTaskState` in `AppState.tasks`, runs the consolidation fork or
 * custom `runner`, streams progress into `AppState.tasks`, and rolls back the
 * consolidation lock on error, abort, or `DreamTask.kill`.
 */
export async function spawnDreamTask(
  options: SpawnDreamTaskOptions,
): Promise<DreamTaskHandle | null> {
  const memoryRoot = options.memoryDir ?? getAutoMemPath()
  const transcriptDir =
    options.transcriptDir ?? getProjectDir(getOriginalCwd())

  let sessionsToReview: string[]
  if (options.sessionsReviewed !== undefined) {
    sessionsToReview = [...options.sessionsReviewed]
  } else {
    const lastConsolidatedAt = await readLastConsolidatedAt(memoryRoot)
    const currentSid = getSessionId()
    const touched = await listSessionsTouchedSince(
      lastConsolidatedAt,
      transcriptDir,
    )
    sessionsToReview = touched.filter(sid => sid !== currentSid)
  }

  const priorMtime =
    options.priorMtime !== undefined
      ? options.priorMtime
      : await tryAcquireConsolidationLock(memoryRoot)
  if (priorMtime === null) {
    return null
  }

  const parentController =
    options.parentAbortController ??
    options.extractContext?.toolUseContext.abortController
  const abortController = parentController
    ? createChildAbortController(parentController)
    : createAbortController()

  const taskId = registerDreamTask(options.setAppState, {
    sessionsReviewing: sessionsToReview.length,
    sessionsReviewed: sessionsToReview,
    priorMtime,
    abortController,
    memoryDir: memoryRoot,
  })

  const done: Promise<AutoDreamExecutionResult> = (async () => {
    const observedFiles = new Set<string>()
    try {
      if (options.runner) {
        const res = await options.runner({
          taskId,
          abortSignal: abortController.signal,
          memoryDir: memoryRoot,
          sessionsReviewed: sessionsToReview,
          reportTurn: (turn, touchedPaths = []) => {
            for (const p of touchedPaths) observedFiles.add(p)
            addDreamTurn(taskId, turn, touchedPaths, options.setAppState)
          },
        })
        if (res?.filesTouched) {
          for (const p of res.filesTouched) observedFiles.add(p)
        }
        if (res?.sessionsReviewed) {
          sessionsToReview = [...res.sessionsReviewed]
        }
      } else if (options.extractContext) {
        const [
          { createCacheSafeParams },
          { runForkedAgent },
          { createAutoMemCanUseTool },
        ] = await Promise.all([
          import('../../utilities/cache_safe_params.js'),
          import('../../utilities/forked_agent.js'),
          import('../../services/extract_memories/extract_memories.js'),
        ])
        const extraLines = [
          'Only read-only Bash commands are permitted; writes are strictly confined to the memory directory.',
          ...(sessionsToReview.length > 0
            ? [
                `Sessions touched since last consolidation: ${sessionsToReview.join(', ')}`,
              ]
            : []),
        ]
        const promptText = buildConsolidationPrompt(
          memoryRoot,
          transcriptDir,
          extraLines.join('\n'),
        )
        const forkRes = await runForkedAgent({
          promptMessages: [createUserMessage({ content: promptText })],
          cacheSafeParams: createCacheSafeParams({
            messages: options.extractContext.messages,
            systemPrompt: options.extractContext.systemPrompt,
            userContext: options.extractContext.userContext,
            systemContext: options.extractContext.systemContext,
            toolUseContext: options.extractContext.toolUseContext,
          }),
          canUseTool: createAutoMemCanUseTool(memoryRoot),
          querySource: 'auto_dream',
          forkLabel: 'auto_dream',
          skipTranscript: true,
          maxTurns: DEFAULT_AUTO_DREAM_MAX_TURNS,
          overrides: { abortController },
          deps: options.deps,
          onMessage: msg => {
            const extracted = extractTurnFromMessage(msg)
            if (extracted) {
              for (const p of extracted.touchedPaths) observedFiles.add(p)
              addDreamTurn(
                taskId,
                extracted.turn,
                extracted.touchedPaths,
                options.setAppState,
              )
            }
          },
        })
        for (const msg of forkRes.messages) {
          const extracted = extractTurnFromMessage(msg)
          if (extracted) {
            for (const p of extracted.touchedPaths) observedFiles.add(p)
          }
        }
      }

      if (abortController.signal.aborted) {
        let wasAlreadyKilled = false
        updateTaskState<DreamTaskState>(taskId, options.setAppState, task => {
          if (task.status === 'killed') {
            wasAlreadyKilled = true
            return task
          }
          return {
            ...task,
            status: 'killed',
            endTime: Date.now(),
            notified: true,
            abortController: undefined,
          }
        })
        if (!wasAlreadyKilled) {
          await rollbackConsolidationLock(priorMtime, memoryRoot)
        }
        return { ran: true, reason: 'failed' }
      }

      const filesTouched = Array.from(observedFiles)
      completeDreamTask(taskId, options.setAppState, {
        filesTouched,
        sessionsReviewed: sessionsToReview,
      })
      logEvent('copilot_auto_dream_completed', {
        filesTouchedCount: filesTouched.length,
        sessionsReviewedCount: sessionsToReview.length,
      })
      if (filesTouched.length > 0 && options.appendSystemMessage) {
        const { createMemorySavedMessage } = await import(
          '../../services/extract_memories/extract_memories.js'
        )
        options.appendSystemMessage(
          createMemorySavedMessage(filesTouched, { verb: 'Improved' }),
        )
      }
      return {
        ran: true,
        reason: 'completed',
        filesTouched,
        sessionsReviewed: sessionsToReview,
      }
    } catch {
      let wasAlreadyKilled = false
      updateTaskState<DreamTaskState>(taskId, options.setAppState, task => {
        if (task.status === 'killed') {
          wasAlreadyKilled = true
          return task
        }
        return prevFailedDreamState(task)
      })
      if (!wasAlreadyKilled) {
        await rollbackConsolidationLock(priorMtime, memoryRoot)
      }
      logEvent('copilot_auto_dream_failed', {})
      return { ran: true, reason: 'failed' }
    }
  })()

  return {
    taskId,
    abortController,
    done,
    cleanup: () => {
      abortController.abort()
    },
  }
}

function prevFailedDreamState(task: DreamTaskState): DreamTaskState {
  return {
    ...task,
    status: 'failed',
    endTime: Date.now(),
    notified: true,
    abortController: undefined,
  }
}

export const DreamTask: Task = {
  name: 'DreamTask',
  type: 'dream',

  async kill(taskId, setAppState) {
    let priorMtime: number | undefined
    let memoryDir: string | undefined
    updateTaskState<DreamTaskState>(taskId, setAppState, task => {
      if (task.status !== 'running' && task.status !== 'pending') {
        return task
      }
      task.abortController?.abort()
      priorMtime = task.priorMtime
      memoryDir = task.memoryDir
      return {
        ...task,
        status: 'killed',
        endTime: Date.now(),
        notified: true,
        abortController: undefined,
      }
    })
    if (priorMtime !== undefined) {
      await rollbackConsolidationLock(priorMtime, memoryDir)
    }
  },
}
