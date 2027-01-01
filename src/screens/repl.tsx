import type { UUID } from 'crypto'
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { getSessionId } from '../bootstrap/state.js'
import { getAllCommands, getCommands } from '../commands.js'
import { useTheme } from '../components/design_system/theme_provider.js'
import { writeTextToSystemClipboard } from '../components/copy_picker.js'
import { FullscreenLayout } from '../components/fullscreen_layout.js'
import { GlobalSearchDialog } from '../components/global_search_dialog.js'
import { HistorySearchDialog } from '../components/history_search_dialog.js'
import { LogoV2 } from '../components/logo_v2.js'
import { ElicitationDialog } from '../components/mcp/elicitation_dialog.js'
import {
  MessageSelector,
  textForResubmit,
} from '../components/message_selector.js'
import { Messages } from '../components/messages.js'
import { ModelPicker } from '../components/model_picker.js'
import { PermissionRequest } from '../components/permissions/permission_request.js'
import { WorkerPendingPermission } from '../components/permissions/worker_pending_permission.js'
import { PromptInput } from '../components/prompt_input/prompt_input.js'
import { QuickOpenDialog } from '../components/quick_open_dialog.js'
import { ScrollKeybindingHandler } from '../components/scroll_keybinding_handler.js'
import { SessionBackgroundHint } from '../components/session_background_hint.js'
import { ExpandShellOutputProvider } from '../components/shell/expand_shell_output_context.js'
import { Spinner, type SpinnerMode } from '../components/spinner.js'
import {
  type StatusNotice,
  StatusNotices,
} from '../components/status_notices.js'
import { TaskListV2, type TodoTaskItem } from '../components/task_list_v2.js'
import { BackgroundTasksDialog } from '../components/tasks/background_tasks_dialog.js'
import { getTotalInputTokens, getTotalOutputTokens } from '../cost_tracker.js'
import {
  appendHistory,
  type PromptHistoryEntry,
  readHistory,
} from '../history.js'
import { useSubsystemHealthNotifications } from '../hooks/notifs/status_notifications.js'
import { useAwaySummary } from '../hooks/use_away_summary.js'
import { useCanUseTool } from '../hooks/use_can_use_tool.js'
import { useCancelRequest } from '../hooks/use_cancel_request.js'
import { useClipboardImageHint } from '../hooks/use_clipboard_image_hint.js'
import { useCommandKeybindings } from '../hooks/use_command_keybindings.js'
import { useCommandQueue } from '../hooks/use_command_queue.js'
import { useFileHistorySnapshotInit } from '../hooks/use_file_history_snapshot_init.js'
import { useInboxPoller } from '../hooks/use_inbox_poller.js'
import { useLspPluginRecommendation } from '../hooks/use_lsp_plugin_recommendation.js'
import { useMainLoopModel } from '../hooks/use_main_loop_model.js'
import { useManagePlugins } from '../hooks/use_manage_plugins.js'
import { useMergedCommands } from '../hooks/use_merged_commands.js'
import { useMergedTools } from '../hooks/use_merged_tools.js'
import { useScheduledTasks } from '../hooks/use_scheduled_tasks.js'
import { useSkillsChange } from '../hooks/use_skills_change.js'
import { useSwarmInitialization } from '../hooks/use_swarm_initialization.js'
import { useSwarmPermissionPoller } from '../hooks/use_swarm_permission_poller.js'
import { useTeammateViewAutoExit } from '../hooks/use_teammate_view_auto_exit.js'
import { useTerminalSize } from '../hooks/use_terminal_size.js'
import { Box } from '../ink/components/box.js'
import type { ScrollBoxHandle } from '../ink/components/scroll_box.js'
import type { InputEvent } from '../ink/events/input_event.js'
import type { Key } from '../ink/events/keyboard_event.js'
import { useApp } from '../ink/hooks/use_app.js'
import { useInput } from '../ink/hooks/use_input.js'
import {
  buildReplCommandContext,
  createInteractiveQueryEngine,
} from '../interactive_helpers.js'
import { useOptionalKeybindingContext } from '../keybindings/keybinding_context.js'
import { useKeybindings } from '../keybindings/use_keybinding.js'
import type { QueryDeps } from '../query/deps.js'
import type { QueryEngine } from '../query_engine.js'
import { partialCompactConversation } from '../services/compact/compact.js'
import { MCPConnectionManager } from '../services/mcp/mcp_connection_manager.js'
import {
  useAppState,
  useAppStateStore,
  useSetAppState,
} from '../state/app_state.js'
import type { Command } from '../types/command.js'
import type { ElicitationRequestEvent } from '../types/forward.js'
import type { BetaContentBlock, BetaMessage } from '../types/llm_ir.js'
import type {
  AssistantMessage,
  Message,
  PartialCompactDirection,
  ProgressMessage,
  SystemCompactBoundaryMessage,
  SystemLocalCommandMessage,
  UserMessage,
} from '../types/message.js'
import { getLastCacheSafeParams } from '../utilities/cache_safe_params.js'
import { getGlobalConfig } from '../utilities/config.js'
import { getContextWindowForModel } from '../utilities/context.js'
import { randomUUID } from '../utilities/crypto.js'
import { getCwd } from '../utilities/cwd.js'
import { fileHistoryRewind } from '../utilities/file_history.js'
import { MessageQueueManager } from '../utilities/message_queue_manager.js'
import { createUserMessage } from '../utilities/messages.js'
import { fromSdkCompactMetadata } from '../utilities/messages/mappers.js'
import { getNextPermissionMode } from '../utilities/permissions/get_next_permission_mode.js'
import type { BashExecutorFn } from '../utilities/process_user_input/process_bash_command.js'
import { processUserInput } from '../utilities/process_user_input/process_user_input.js'
import { loadFullLog } from '../utilities/session_storage.js'
import {
  FileSuggestionEngine,
  getSharedFileSuggestionEngine,
} from '../utilities/suggestions/file_suggestions.js'
import { resolveLeaderSandboxPermission } from '../utilities/swarm/leader_permission_bridge.js'
import { resolvePermission } from '../utilities/swarm/permission_sync.js'
import { stopTask } from '../tasks/stop_task.js'
import {
  isBackgroundTask,
  isInProcessTeammateTask,
  isPanelAgentTask,
} from '../tasks/types.js'
import {
  getTaskListId,
  listTasks,
  onTasksUpdated,
} from '../utilities/tasks.js'
import { getTeamName } from '../utilities/teammate.js'

export type ReplProps = {
  initialPrompt?: string
  initialMessages?: Message[]
  commands?: Command[]
  cwd?: string
  fullscreen?: boolean
  queryEngine?: QueryEngine
  queryDeps?: QueryDeps
  fileEngine?: FileSuggestionEngine
  bashExecutor?: BashExecutorFn
  historyPath?: string
  skipHooks?: boolean
  onExit?: () => void
  onMessagesChange?: (messages: readonly Message[]) => void
}

type ActiveModal =
  | 'none'
  | 'history'
  | 'search'
  | 'quick_open'
  | 'rewind'
  | 'model'
  | 'tasks'

const EXIT_CONFIRM_WINDOW_MS = 2000

type LiveSpinnerState = {
  mode: SpinnerMode
  startTimeMs: number
  lastActivityAtMs: number
  tokenCount: number
  thinkingStatus: 'thinking' | number | null
}

const DOUBLE_ESC_WINDOW_MS = 800

function ReplGlobalKeyHandler({
  onInput,
}: {
  onInput: (ch: string, key: Key, event: InputEvent) => void
}): null {
  useInput(onInput)
  return null
}

/**
 * 1:1 `v1` Interactive 3-slot Copilot CLI REPL integrating:
 * - `LogoV2` 2-panel `<Clawd />` welcome banner & `<CondensedLogo />`
 * - Virtualized / `OffscreenFreeze` transcript with `⎿` tool result hierarchy
 * - `v1` RGB wave-shimmer `Spinner` with thinking status & `⎿ Tip` line
 * - Top/bottom horizontal rule `PromptInput` with `?` `PromptInputHelpMenu`
 *   and `PromptInputFooter` (`⏵⏵ accept edits on` / `⏸ plan mode on`)
 * - Top-rule `PermissionDialog` per-tool interactive approval panels
 */
export function REPL({
  initialPrompt,
  initialMessages = [],
  commands: propCommands,
  cwd: propCwd,
  fullscreen = false,
  queryEngine: externalEngine,
  queryDeps,
  fileEngine: propFileEngine,
  bashExecutor,
  historyPath,
  skipHooks = false,
  onExit,
  onMessagesChange,
}: ReplProps): React.ReactNode {
  const cwd = propCwd ?? getCwd()
  const { columns, rows } = useTerminalSize()
  const { exit: exitInk } = useApp()
  const [theme] = useTheme()
  const store = useAppStateStore()
  const setAppState = useSetAppState()
  const permissionMode = useAppState(s => s.toolPermissionContext.mode)
  const mcpClients = useAppState(s => s.mcp.clients)
  const elicitationQueue = useAppState(s => s.elicitation.queue)
  const workerPermQueue = useAppState(s => s.workerSandboxPermissions.queue)
  const pendingWorkerToolReq = useAppState(s => s.pendingWorkerRequest)
  const hasBackgroundTasks = useAppState(s =>
    Object.values(s.tasks).some(
      t => isBackgroundTask(t) || isPanelAgentTask(t),
    ),
  )
  const verbose = useAppState(s => s.verbose)
  const fastMode = useAppState(s => s.fastMode)
  const expandedView = useAppState(s => s.expandedView)
  const sessionTodosMap = useAppState(s => s.todos)
  const statusLineCommand = useAppState(s => s.settings.statusLine?.command)
  const mainLoopModel = useMainLoopModel()
  const hasKeybindingProvider = useOptionalKeybindingContext() !== null
  const [, setRedrawTick] = useState(0)

  const [baseCommands, setBaseCommands] = useState<Command[]>(
    () => propCommands ?? getAllCommands(),
  )
  useEffect(() => {
    if (propCommands) {
      setBaseCommands(propCommands)
      return
    }
    let cancelled = false
    void getCommands(cwd).then(loaded => {
      if (!cancelled) setBaseCommands(loaded)
    })
    return () => {
      cancelled = true
    }
  }, [propCommands, cwd])

  useManagePlugins(!skipHooks && process.env.NODE_ENV !== 'test')
  useSkillsChange(
    cwd,
    setBaseCommands,
    !skipHooks && process.env.NODE_ENV !== 'test',
  )

  const commands = useMergedCommands(baseCommands)
  const mergedTools = useMergedTools()
  const fileEngine = useMemo(() => {
    const eng = propFileEngine ?? getSharedFileSuggestionEngine()
    if (!propFileEngine && eng.size() === 0) {
      eng.ensureIndexed(cwd, 2000)
    }
    return eng
  }, [propFileEngine, cwd])

  const queueManagerRef = useRef<MessageQueueManager | null>(null)
  if (!queueManagerRef.current) {
    queueManagerRef.current = new MessageQueueManager()
  }
  const queue = useCommandQueue(queueManagerRef.current)

  const { canUseTool, pendingRequest, resolvePendingRequest } = useCanUseTool()
  const { beginRequest, cancelRequest, clearRequest } = useCancelRequest()

  const engineRef = useRef<QueryEngine | null>(externalEngine ?? null)
  if (!engineRef.current) {
    engineRef.current = createInteractiveQueryEngine({
      cwd,
      canUseTool,
      getAppState: () => store.getState(),
      setAppState,
      initialMessages,
      commands,
      deps: queryDeps,
    })
  }

  useEffect(() => {
    if (externalEngine) return
    engineRef.current?.setTools(mergedTools)
    engineRef.current?.setCommands(commands)
    engineRef.current?.setMcpClients(mcpClients)
  }, [externalEngine, mergedTools, commands, mcpClients])

  const [startedWithMessages] = useState(() => initialMessages.length > 0)
  const [messages, setMessagesState] = useState<Message[]>(() => [
    ...initialMessages,
  ])
  const messagesRef = useRef<Message[]>(messages)
  messagesRef.current = messages

  const setMessages = useCallback(
    (updater: (prev: Message[]) => Message[]) => {
      setMessagesState(prev => {
        const next = updater(prev)
        messagesRef.current = next
        onMessagesChange?.(next)
        return next
      })
    },
    [onMessagesChange],
  )

  const [input, setInput] = useState('')
  const [isLoading, setIsLoading] = useState(false)
  const [streamingUuid, setStreamingUuid] = useState<string | null>(null)
  const [spinnerState, setSpinnerState] = useState<LiveSpinnerState | null>(
    null,
  )
  const [vimEnabled, setVimEnabled] = useState<boolean>(
    () => getGlobalConfig().editorMode === 'vim',
  )
  const [activeCommandOverlay, setActiveCommandOverlay] =
    useState<React.ReactNode>(null)
  const [activeModal, setActiveModal] = useState<ActiveModal>('none')
  const [notices, setNotices] = useState<StatusNotice[]>([])
  const [historyEntries, setHistoryEntries] = useState<PromptHistoryEntry[]>(
    () => readHistory({ historyPath }),
  )
  const lastEscTimestampRef = useRef<number>(0)
  const sessionTitleRef = useRef<string | undefined>(undefined)
  const sessionTagsRef = useRef<string[]>([])
  const lastCopiedRef = useRef<string>('')
  const [exitPending, setExitPending] = useState<{
    show: boolean
    key?: string
  }>({ show: false })
  const exitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [todoItems, setTodoItems] = useState<TodoTaskItem[]>([])

  useEffect(() => {
    return () => {
      if (exitTimerRef.current) clearTimeout(exitTimerRef.current)
    }
  }, [])

  useEffect(() => {
    if (expandedView !== 'tasks') return
    let cancelled = false
    const refreshTodos = () => {
      void listTasks(getTaskListId())
        .then(items => {
          if (!cancelled) {
            setTodoItems(
              items.map(t => ({
                id: t.id,
                subject: t.subject,
                description: t.description,
                activeForm: t.activeForm,
                status: t.status,
                owner: t.owner,
                blockedBy: t.blockedBy,
              })),
            )
          }
        })
        .catch(() => {})
    }
    refreshTodos()
    const unsub = onTasksUpdated(refreshTodos)
    return () => {
      cancelled = true
      unsub()
    }
  }, [expandedView])

  useFileHistorySnapshotInit(
    undefined,
    store.getState().fileHistory,
    next => setAppState(prev => ({ ...prev, fileHistory: next })),
  )
  useAwaySummary(messages, setMessages, isLoading, {
    enabled: !skipHooks && process.env.NODE_ENV !== 'test',
  })
  const lspRecommendationOverlay = useLspPluginRecommendation(
    !skipHooks && process.env.NODE_ENV !== 'test',
  )
  const bgFeaturesEnabled = !skipHooks && process.env.NODE_ENV !== 'test'
  useScheduledTasks({
    isLoading,
    enabled: bgFeaturesEnabled,
    dir: cwd,
  })
  useSwarmInitialization(bgFeaturesEnabled)
  useInboxPoller(setAppState, { enabled: bgFeaturesEnabled })
  useSwarmPermissionPoller(setAppState, { enabled: bgFeaturesEnabled })
  useTeammateViewAutoExit()
  useSubsystemHealthNotifications({ enabled: bgFeaturesEnabled })
  useClipboardImageHint({ checkOnMount: bgFeaturesEnabled })

  const scrollRef = useRef<ScrollBoxHandle | null>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const [stickyBottom, setStickyBottom] = useState(true)
  const [jumpToIndex, setJumpToIndex] = useState<number | null>(null)

  const appendSystemInfo = useCallback(
    (text: string, level: 'info' | 'warning' = 'info') => {
      const msg: SystemLocalCommandMessage = {
        type: 'system',
        subtype: 'local_command',
        content: text,
        level,
        uuid: randomUUID() as UUID,
        timestamp: new Date().toISOString(),
      }
      setMessages(prev => [...prev, msg])
    },
    [setMessages],
  )

  const handleRequestExit = useCallback(() => {
    cancelRequest()
    if (onExit) onExit()
    else exitInk()
  }, [cancelRequest, onExit, exitInk])

  const submitToModel = useCallback(
    async (
      promptPayload: string | import('../types/llm_ir.js').ContentBlockParam[],
    ) => {
      const engine = engineRef.current!
      const ac = beginRequest()
      const turnStartedAt = Date.now()
      setIsLoading(true)
      setSpinnerState({
        mode: 'requesting',
        startTimeMs: turnStartedAt,
        lastActivityAtMs: turnStartedAt,
        tokenCount: 0,
        thinkingStatus: null,
      })

      let draftId = randomUUID() as UUID
      let streamedThinking = ''
      let streamedText = ''
      let streamedChars = 0
      let reportedOutputTokens = 0
      let thinkingStartedAt: number | null = null
      let lastThoughtDurationMs: number | null = null

      const upsertDraftMessage = () => {
        const draftBlocks: BetaContentBlock[] = []
        if (streamedThinking) {
          draftBlocks.push({ type: 'thinking', thinking: streamedThinking })
        }
        if (streamedText) {
          draftBlocks.push({ type: 'text', text: streamedText })
        }
        if (draftBlocks.length === 0) return

        const activeDraftId = draftId
        setStreamingUuid(activeDraftId)
        const liveMsg: AssistantMessage = {
          type: 'assistant',
          uuid: activeDraftId,
          timestamp: new Date().toISOString(),
          requestId: undefined,
          message: {
            id: activeDraftId,
            type: 'message',
            role: 'assistant',
            model: mainLoopModel,
            content: draftBlocks,
            stop_reason: null,
            stop_sequence: null,
            usage: {
              input_tokens: 0,
              output_tokens: 0,
              cache_creation_input_tokens: 0,
              cache_read_input_tokens: 0,
            } as BetaMessage['usage'],
          } as BetaMessage,
        }
        setMessages(prev => {
          const idx = prev.findIndex(m => m.uuid === activeDraftId)
          if (idx >= 0) {
            const copy = [...prev]
            copy[idx] = liveMsg
            return copy
          }
          return [...prev, liveMsg]
        })
      }

      try {
        for await (const sdkMsg of engine.submitMessage(promptPayload)) {
          if (ac.signal.aborted) break
          const now = Date.now()

          if (sdkMsg.type === 'stream_event') {
            const ev = sdkMsg.event
            if (ev.type === 'message_start') {
              streamedThinking = ''
              streamedText = ''
              setSpinnerState(prev => ({
                mode: 'thinking',
                startTimeMs: prev?.startTimeMs ?? turnStartedAt,
                lastActivityAtMs: now,
                tokenCount: prev?.tokenCount ?? 0,
                thinkingStatus: prev?.thinkingStatus ?? null,
              }))
            } else if (ev.type === 'content_block_start') {
              const cb = ev.content_block
              if (cb.type === 'thinking') {
                thinkingStartedAt = thinkingStartedAt ?? now
                setSpinnerState(prev => ({
                  mode: 'thinking',
                  startTimeMs: prev?.startTimeMs ?? turnStartedAt,
                  lastActivityAtMs: now,
                  tokenCount: prev?.tokenCount ?? 0,
                  thinkingStatus: 'thinking',
                }))
              } else if (cb.type === 'text') {
                if (thinkingStartedAt !== null) {
                  lastThoughtDurationMs = Math.max(1000, now - thinkingStartedAt)
                  thinkingStartedAt = null
                }
                setSpinnerState(prev => ({
                  mode: 'responding',
                  startTimeMs: prev?.startTimeMs ?? turnStartedAt,
                  lastActivityAtMs: now,
                  tokenCount: prev?.tokenCount ?? 0,
                  thinkingStatus: lastThoughtDurationMs,
                }))
              } else if (cb.type === 'tool_use') {
                if (thinkingStartedAt !== null) {
                  lastThoughtDurationMs = Math.max(1000, now - thinkingStartedAt)
                  thinkingStartedAt = null
                }
                setSpinnerState(prev => ({
                  mode: 'tool-input',
                  startTimeMs: prev?.startTimeMs ?? turnStartedAt,
                  lastActivityAtMs: now,
                  tokenCount: prev?.tokenCount ?? 0,
                  thinkingStatus: lastThoughtDurationMs,
                }))
              }
            } else if (ev.type === 'content_block_delta') {
              if (ev.delta.type === 'thinking_delta') {
                thinkingStartedAt = thinkingStartedAt ?? now
                streamedThinking += ev.delta.thinking
                streamedChars += ev.delta.thinking.length
                const tokens =
                  reportedOutputTokens ||
                  Math.max(1, Math.round(streamedChars / 4))
                setSpinnerState(prev => ({
                  mode: 'thinking',
                  startTimeMs: prev?.startTimeMs ?? turnStartedAt,
                  lastActivityAtMs: now,
                  tokenCount: tokens,
                  thinkingStatus: 'thinking',
                }))
                upsertDraftMessage()
              } else if (ev.delta.type === 'text_delta') {
                if (thinkingStartedAt !== null) {
                  lastThoughtDurationMs = Math.max(1000, now - thinkingStartedAt)
                  thinkingStartedAt = null
                }
                streamedText += ev.delta.text
                streamedChars += ev.delta.text.length
                const tokens =
                  reportedOutputTokens ||
                  Math.max(1, Math.round(streamedChars / 4))
                setSpinnerState(prev => ({
                  mode: 'responding',
                  startTimeMs: prev?.startTimeMs ?? turnStartedAt,
                  lastActivityAtMs: now,
                  tokenCount: tokens,
                  thinkingStatus: lastThoughtDurationMs,
                }))
                upsertDraftMessage()
              } else if (ev.delta.type === 'input_json_delta') {
                streamedChars += ev.delta.partial_json.length
                const tokens =
                  reportedOutputTokens ||
                  Math.max(1, Math.round(streamedChars / 4))
                setSpinnerState(prev => ({
                  mode: 'tool-input',
                  startTimeMs: prev?.startTimeMs ?? turnStartedAt,
                  lastActivityAtMs: now,
                  tokenCount: tokens,
                  thinkingStatus: lastThoughtDurationMs,
                }))
              }
            } else if (ev.type === 'message_delta') {
              if (ev.usage?.output_tokens && ev.usage.output_tokens > 0) {
                reportedOutputTokens = ev.usage.output_tokens
              }
              const tokens =
                reportedOutputTokens ||
                (streamedChars > 0
                  ? Math.max(1, Math.round(streamedChars / 4))
                  : 0)
              setSpinnerState(prev => ({
                mode: prev?.mode ?? 'responding',
                startTimeMs: prev?.startTimeMs ?? turnStartedAt,
                lastActivityAtMs: now,
                tokenCount: tokens,
                thinkingStatus: prev?.thinkingStatus ?? lastThoughtDurationMs,
              }))
            }
          } else if (sdkMsg.type === 'assistant') {
            if (sdkMsg.parent_tool_use_id !== null) {
              const parentId = sdkMsg.parent_tool_use_id
              const subAssistantMsg: AssistantMessage = {
                type: 'assistant',
                uuid: sdkMsg.uuid as UUID,
                timestamp: new Date().toISOString(),
                requestId: undefined,
                message: sdkMsg.message as BetaMessage,
              }
              const subProgressMsg: ProgressMessage = {
                type: 'progress',
                toolUseId: parentId,
                parentToolUseId: parentId,
                uuid: randomUUID() as UUID,
                timestamp: new Date().toISOString(),
                data: {
                  type: 'agent_progress',
                  message: subAssistantMsg,
                } as unknown as ProgressMessage['data'],
              }
              setMessages(prev => [...prev, subProgressMsg])
              setSpinnerState(prev =>
                prev ? { ...prev, mode: 'tool-use', lastActivityAtMs: now } : null,
              )
              continue
            }

            const completedDraftId = draftId
            const finalAssistant: AssistantMessage = {
              type: 'assistant',
              uuid: sdkMsg.uuid as UUID,
              timestamp: new Date().toISOString(),
              requestId: undefined,
              message: sdkMsg.message as BetaMessage,
              ...(sdkMsg.error
                ? { error: sdkMsg.error, isApiErrorMessage: true }
                : {}),
            }
            setMessages(prev => {
              const withoutDraft = prev.filter(m => m.uuid !== completedDraftId)
              const existingIdx = withoutDraft.findIndex(
                m => m.uuid === finalAssistant.uuid,
              )
              if (existingIdx >= 0) {
                const copy = [...withoutDraft]
                copy[existingIdx] = finalAssistant
                return copy
              }
              return [...withoutDraft, finalAssistant]
            })
            setStreamingUuid(null)
            draftId = randomUUID() as UUID
            streamedThinking = ''
            streamedText = ''

            const hasToolUse = (finalAssistant.message.content ?? []).some(
              b => b.type === 'tool_use',
            )
            if (hasToolUse) {
              setSpinnerState(prev => ({
                mode: 'tool-use',
                startTimeMs: prev?.startTimeMs ?? turnStartedAt,
                lastActivityAtMs: now,
                tokenCount: prev?.tokenCount ?? 0,
                thinkingStatus: lastThoughtDurationMs,
              }))
            }
          } else if (sdkMsg.type === 'user') {
            if (sdkMsg.isReplay) {
              setSpinnerState(prev =>
                prev ? { ...prev, lastActivityAtMs: now } : null,
              )
              continue
            }
            if (sdkMsg.parent_tool_use_id !== null) {
              const parentId = sdkMsg.parent_tool_use_id
              const subUserMsg = createUserMessage({
                content: sdkMsg.message.content,
                uuid: (sdkMsg.uuid ?? randomUUID()) as UUID,
                timestamp: sdkMsg.timestamp,
                ...(sdkMsg.tool_use_result !== undefined
                  ? { toolUseResult: sdkMsg.tool_use_result }
                  : {}),
              })
              const subProgressMsg: ProgressMessage = {
                type: 'progress',
                toolUseId: parentId,
                parentToolUseId: parentId,
                uuid: randomUUID() as UUID,
                timestamp: new Date().toISOString(),
                data: {
                  type: 'agent_progress',
                  message: subUserMsg,
                } as unknown as ProgressMessage['data'],
              }
              setMessages(prev => [...prev, subProgressMsg])
              setSpinnerState(prev =>
                prev ? { ...prev, lastActivityAtMs: now } : null,
              )
              continue
            }
            const toolResultUserMsg = createUserMessage({
              content: sdkMsg.message.content,
              uuid: (sdkMsg.uuid ?? randomUUID()) as UUID,
              timestamp: sdkMsg.timestamp,
              ...(sdkMsg.isSynthetic ? { isMeta: true } : {}),
              ...(sdkMsg.tool_use_result !== undefined
                ? { toolUseResult: sdkMsg.tool_use_result }
                : {}),
            })
            setMessages(prev => {
              const existingIdx = prev.findIndex(
                m => m.uuid === toolResultUserMsg.uuid,
              )
              if (existingIdx >= 0) {
                const copy = [...prev]
                copy[existingIdx] = toolResultUserMsg
                return copy
              }
              return [...prev, toolResultUserMsg]
            })
            setSpinnerState(prev => ({
              mode: 'requesting',
              startTimeMs: prev?.startTimeMs ?? turnStartedAt,
              lastActivityAtMs: now,
              tokenCount: prev?.tokenCount ?? 0,
              thinkingStatus: lastThoughtDurationMs,
            }))
          } else if (sdkMsg.type === 'tool_progress') {
            const targetToolUseId =
              sdkMsg.parent_tool_use_id ?? sdkMsg.tool_use_id
            const progressText =
              sdkMsg.output && sdkMsg.output.trim()
                ? sdkMsg.output
                : sdkMsg.elapsed_time_seconds >= 2
                  ? `Running… (${Math.floor(sdkMsg.elapsed_time_seconds)}s)`
                  : ''
            if (
              targetToolUseId &&
              progressText &&
              sdkMsg.parent_tool_use_id === null
            ) {
              const liveProgressMsg: ProgressMessage = {
                type: 'progress',
                toolUseId: sdkMsg.tool_use_id,
                parentToolUseId: '',
                uuid: sdkMsg.uuid,
                timestamp: new Date().toISOString(),
                data: {
                  type:
                    sdkMsg.tool_name === 'PowerShell'
                      ? 'powershell_progress'
                      : 'bash_progress',
                  output: sdkMsg.output ?? '',
                  progressMessage: progressText,
                  elapsedTimeSeconds: sdkMsg.elapsed_time_seconds,
                } as unknown as ProgressMessage['data'],
              }
              setMessages(prev => {
                const existingIdx = prev.findIndex(
                  m =>
                    m.type === 'progress' &&
                    m.toolUseId === sdkMsg.tool_use_id &&
                    ((m.data as { type?: string })?.type === 'bash_progress' ||
                      (m.data as { type?: string })?.type ===
                        'powershell_progress'),
                )
                if (existingIdx >= 0) {
                  const copy = [...prev]
                  copy[existingIdx] = liveProgressMsg
                  return copy
                }
                return [...prev, liveProgressMsg]
              })
            }
            setSpinnerState(prev =>
              prev ? { ...prev, mode: 'tool-use', lastActivityAtMs: now } : null,
            )
          } else if (sdkMsg.type === 'system') {
            if (sdkMsg.subtype === 'api_retry') {
              const waitSec = (sdkMsg.retry_delay_ms / 1000).toFixed(1)
              appendSystemInfo(
                `API transient error${sdkMsg.error_status ? ` (HTTP ${sdkMsg.error_status})` : ''} — retrying (${sdkMsg.attempt}/${sdkMsg.max_retries}) in ${waitSec}s…`,
                'warning',
              )
            } else if (sdkMsg.subtype === 'compact_boundary') {
              const boundaryMsg: SystemCompactBoundaryMessage = {
                type: 'system',
                subtype: 'compact_boundary',
                content: 'Conversation compacted',
                level: 'info',
                compactMetadata: fromSdkCompactMetadata(
                  sdkMsg.compact_metadata,
                ),
                uuid: sdkMsg.uuid,
                timestamp: new Date().toISOString(),
              }
              setMessages(prev => [...prev, boundaryMsg])
            }
          } else if (sdkMsg.type === 'result') {
            if (
              sdkMsg.is_error &&
              (sdkMsg.subtype === 'error_max_turns' ||
                sdkMsg.subtype === 'error_max_budget_usd') &&
              sdkMsg.errors.length > 0
            ) {
              appendSystemInfo(sdkMsg.errors.join('; '), 'warning')
            }
          }
        }
      } catch (err) {
        appendSystemInfo(
          `Error: ${err instanceof Error ? err.message : String(err)}`,
          'warning',
        )
      } finally {
        clearRequest()
        setStreamingUuid(null)
        setSpinnerState(null)
        setIsLoading(false)
      }
    },
    [beginRequest, clearRequest, mainLoopModel, setMessages, appendSystemInfo],
  )

  const handleUserSubmit = useCallback(
    async (rawText: string) => {
      const trimmed = rawText.trim()
      if (!trimmed) return

      setInput('')
      const recorded = appendHistory(trimmed, { historyPath })
      if (recorded) {
        setHistoryEntries(prev => [recorded, ...prev])
      }

      const cmdContext = buildReplCommandContext({
        messages: messagesRef.current,
        setMessages,
        abortController: new AbortController(),
        theme,
        canUseTool,
        readFileState: engineRef.current?.getReadFileState(),
        runtime: {
          getAppState: () => store.getState(),
          setAppState,
          onRequestExit: handleRequestExit,
          onToggleVim: explicit => {
            let nextVal = false
            setVimEnabled(prev => {
              nextVal = explicit !== undefined ? explicit : !prev
              return nextVal
            })
            return explicit !== undefined ? explicit : !vimEnabled
          },
          getSessionTitle: () => sessionTitleRef.current,
          setSessionTitle: title => {
            sessionTitleRef.current = title
          },
          getSessionTags: () => sessionTagsRef.current,
          addSessionTag: tag => {
            if (!sessionTagsRef.current.includes(tag)) {
              sessionTagsRef.current = [...sessionTagsRef.current, tag]
            }
          },
          removeSessionTag: tag => {
            sessionTagsRef.current = sessionTagsRef.current.filter(
              t => t !== tag,
            )
          },
          copyToClipboard: text => {
            lastCopiedRef.current = text
            return writeTextToSystemClipboard(text)
          },
          getAllCommands: () => commands,
          getTools: () => mergedTools,
          onResumeSession: async (_sessionId, log) => {
            const hydrated =
              log.isLite || (log.messages.length === 0 && log.fullPath)
                ? await loadFullLog(log)
                : log
            const restored = (hydrated.messages ?? []) as unknown as Message[]
            setMessages(() => restored)
            engineRef.current?.setMessages(restored)
            if (hydrated.customTitle) {
              sessionTitleRef.current = hydrated.customTitle
            }
          },
          openMessageSelector: () => setActiveModal('rewind'),
          openCommandOverlay: element => setActiveCommandOverlay(element),
          closeCommandOverlay: (result, opts) => {
            setActiveCommandOverlay(null)
            if (result && opts?.display !== 'skip') {
              appendSystemInfo(result)
            }
          },
        },
      })

      const routed = await processUserInput({
        input: rawText,
        commands,
        context: cmdContext,
        isLoading,
        queueManager: queueManagerRef.current!,
        permissionMode,
        cwd,
        skipHooks,
        bashExecutor,
        onLocalJsxDone: (result, opts) => {
          setActiveCommandOverlay(null)
          if (result && opts?.display !== 'skip') {
            appendSystemInfo(result)
          }
          if (opts?.submitNextInput && opts.nextInput) {
            const goalText = opts.nextInput
            setMessages(prev => [...prev, createUserMessage({ content: goalText })])
            void submitToModel(goalText)
          } else if (opts?.nextInput) {
            setInput(opts.nextInput)
          }
        },
      })

      switch (routed.kind) {
        case 'empty':
          return
        case 'queued':
          return
        case 'bash':
          setMessages(prev => [...prev, routed.result.userMessage])
          return
        case 'slash': {
          const r = routed.result
          if (r.kind === 'local_text') {
            setMessages(prev => [...prev, ...r.messages])
          } else if (r.kind === 'local_jsx') {
            if (r.element) setActiveCommandOverlay(r.element)
          } else if (r.kind === 'prompt') {
            await submitToModel(r.blocks)
          } else if (r.kind === 'not_found') {
            appendSystemInfo(r.error, 'warning')
          }
          return
        }
        case 'prompt': {
          const promptResult = routed.result
          if (promptResult.blocked) {
            appendSystemInfo(`Blocked: ${promptResult.reason}`, 'warning')
            return
          }
          setMessages(prev => [...prev, promptResult.userMessage])
          await submitToModel(promptResult.expandedText)
          return
        }
      }
    },
    [
      historyPath,
      setMessages,
      theme,
      canUseTool,
      store,
      setAppState,
      handleRequestExit,
      vimEnabled,
      commands,
      isLoading,
      permissionMode,
      cwd,
      skipHooks,
      bashExecutor,
      appendSystemInfo,
      submitToModel,
    ],
  )

  useEffect(() => {
    if (isLoading) return
    const nextQueued = queueManagerRef.current?.dequeue()
    if (nextQueued) {
      setNotices([])
      void handleUserSubmit(nextQueued.text)
    }
  }, [isLoading, handleUserSubmit])

  const initialSubmittedRef = useRef(false)
  useEffect(() => {
    if (initialPrompt && !initialSubmittedRef.current) {
      initialSubmittedRef.current = true
      void handleUserSubmit(initialPrompt)
    }
  }, [initialPrompt, handleUserSubmit])

  const armOrConfirmExit = useCallback(
    (keyName: 'Ctrl-C' | 'Ctrl-D') => {
      if (exitPending.show) {
        if (exitTimerRef.current) {
          clearTimeout(exitTimerRef.current)
          exitTimerRef.current = null
        }
        setExitPending({ show: false })
        handleRequestExit()
        return
      }
      if (exitTimerRef.current) clearTimeout(exitTimerRef.current)
      setExitPending({ show: true, key: keyName })
      exitTimerRef.current = setTimeout(() => {
        exitTimerRef.current = null
        setExitPending({ show: false })
      }, EXIT_CONFIRM_WINDOW_MS)
    },
    [exitPending.show, handleRequestExit],
  )

  const handleToggleTodos = useCallback(() => {
    setAppState(prev => {
      const hasRunningTeammates = Object.values(prev.tasks).some(
        t => isInProcessTeammateTask(t) && t.status === 'running',
      )
      if (hasRunningTeammates) {
        const nextView =
          prev.expandedView === 'none'
            ? 'tasks'
            : prev.expandedView === 'tasks'
              ? 'teammates'
              : 'none'
        return { ...prev, expandedView: nextView }
      }
      return {
        ...prev,
        expandedView: prev.expandedView === 'tasks' ? 'none' : 'tasks',
      }
    })
  }, [setAppState])

  const handleKillBackgroundAgents = useCallback(() => {
    const tasks = Object.values(store.getState().tasks)
    const runningAgents = tasks.filter(
      t =>
        (t.type === 'local_agent' ||
          t.type === 'in_process_teammate' ||
          t.type === 'remote_agent' ||
          t.type === 'local_workflow') &&
        (t.status === 'running' || t.status === 'pending'),
    )
    if (runningAgents.length === 0) {
      appendSystemInfo('No running background agents to stop.')
      return
    }
    for (const agent of runningAgents) {
      void stopTask(agent.id, () => store.getState(), setAppState).catch(
        () => {},
      )
    }
    appendSystemInfo(
      `Stopped ${runningAgents.length} background agent${runningAgents.length === 1 ? '' : 's'}.`,
    )
  }, [store, setAppState, appendSystemInfo])

  const activeDiskWorkerPerm = pendingWorkerToolReq?.requestId
    ? pendingWorkerToolReq
    : null

  const handleGlobalKeyInput = useCallback(
    (ch: string, key: Key, event: InputEvent) => {
      if (event.immediatePropagationStopped) return
      const isCtrlC = key.ctrl && ch.toLowerCase() === 'c'
      const isCtrlD = key.ctrl && ch.toLowerCase() === 'd'

      if (exitPending.show && !isCtrlC && !isCtrlD) {
        if (exitTimerRef.current) {
          clearTimeout(exitTimerRef.current)
          exitTimerRef.current = null
        }
        setExitPending({ show: false })
      }

      const isModalOpen =
        Boolean(pendingRequest) ||
        Boolean(elicitationQueue[0]) ||
        Boolean(workerPermQueue[0]) ||
        Boolean(activeDiskWorkerPerm) ||
        Boolean(activeCommandOverlay) ||
        Boolean(lspRecommendationOverlay) ||
        activeModal !== 'none'

      if (!hasKeybindingProvider) {
        if (key.ctrl && ch.toLowerCase() === 'o' && !isModalOpen) {
          setAppState(prev => ({ ...prev, verbose: !prev.verbose }))
          event.stopImmediatePropagation()
          return
        }
        if (
          key.ctrl &&
          !key.shift &&
          ch.toLowerCase() === 't' &&
          !isModalOpen
        ) {
          handleToggleTodos()
          event.stopImmediatePropagation()
          return
        }
      }
      if (isCtrlC) {
        if (isLoading) {
          cancelRequest()
          appendSystemInfo('Interrupted · What should Copilot do instead?')
        } else if (pendingRequest) {
          resolvePendingRequest({
            behavior: 'deny',
            message: 'Interrupted by user.',
          })
        } else if (elicitationQueue[0]) {
          ;(elicitationQueue[0] as ElicitationRequestEvent).resolve?.({
            action: 'cancel',
          })
          setAppState(prev => ({
            ...prev,
            elicitation: {
              queue: prev.elicitation.queue.slice(1),
            },
          }))
        } else if (workerPermQueue[0]) {
          void resolveLeaderSandboxPermission({
            requestId: workerPermQueue[0].requestId,
            allow: false,
            setAppState,
            teamName: getTeamName(),
          })
        } else if (activeDiskWorkerPerm?.requestId) {
          const reqId = activeDiskWorkerPerm.requestId
          const team = activeDiskWorkerPerm.teamName ?? getTeamName()
          void resolvePermission(
            reqId,
            {
              decision: 'rejected',
              resolvedBy: 'leader',
              feedback: 'Interrupted by user.',
            },
            team,
          )
          setAppState(prev => ({
            ...prev,
            pendingWorkerRequest: null,
          }))
        } else if (activeCommandOverlay) {
          setActiveCommandOverlay(null)
        } else if (activeModal !== 'none') {
          setActiveModal('none')
        } else if (input.length > 0) {
          setInput('')
        } else {
          armOrConfirmExit('Ctrl-C')
        }
        event.stopImmediatePropagation()
        return
      }
      if (isCtrlD && !isLoading && !isModalOpen && input.length === 0) {
        armOrConfirmExit('Ctrl-D')
        event.stopImmediatePropagation()
        return
      }
      if (
        key.escape &&
        !pendingRequest &&
        !activeDiskWorkerPerm &&
        !activeCommandOverlay
      ) {
        if (isLoading) {
          cancelRequest()
          appendSystemInfo('Interrupted · What should Copilot do instead?')
          event.stopImmediatePropagation()
          return
        }
        if (activeModal === 'none' && input.length === 0) {
          const now = Date.now()
          if (
            key.meta ||
            now - lastEscTimestampRef.current <= DOUBLE_ESC_WINDOW_MS
          ) {
            lastEscTimestampRef.current = 0
            setActiveModal('rewind')
            event.stopImmediatePropagation()
            return
          }
          lastEscTimestampRef.current = now
        }
      }
      if (!hasKeybindingProvider) {
        if (key.ctrl && key.shift && ch.toLowerCase() === 'f' && !isModalOpen) {
          setActiveModal('search')
          event.stopImmediatePropagation()
          return
        }
        if (key.ctrl && key.shift && ch.toLowerCase() === 'p' && !isModalOpen) {
          setActiveModal('quick_open')
          event.stopImmediatePropagation()
          return
        }
      }
    },
    [
      exitPending.show,
      hasKeybindingProvider,
      setAppState,
      handleToggleTodos,
      isLoading,
      cancelRequest,
      appendSystemInfo,
      activeCommandOverlay,
      activeModal,
      input.length,
      armOrConfirmExit,
      resolvePendingRequest,
      pendingRequest,
      elicitationQueue,
      workerPermQueue,
      activeDiskWorkerPerm,
      lspRecommendationOverlay,
    ],
  )

  const handleCyclePermissionMode = useCallback(() => {
    setAppState(prev => ({
      ...prev,
      toolPermissionContext: {
        ...prev.toolPermissionContext,
        mode: getNextPermissionMode(prev.toolPermissionContext.mode),
      },
    }))
  }, [setAppState])

  const usedTokens = getTotalInputTokens() + getTotalOutputTokens()
  const contextWindow = useMemo(
    () => getContextWindowForModel(mainLoopModel),
    [mainLoopModel],
  )
  const activeElicitation = elicitationQueue[0] as
    | ElicitationRequestEvent
    | undefined
  const activeWorkerPerm = workerPermQueue[0]
  const hasBlockingOverlay =
    Boolean(pendingRequest) ||
    Boolean(activeWorkerPerm) ||
    Boolean(activeDiskWorkerPerm) ||
    Boolean(activeElicitation) ||
    Boolean(activeCommandOverlay) ||
    Boolean(lspRecommendationOverlay) ||
    activeModal !== 'none'

  useKeybindings(
    {
      'app:toggleTranscript': () => {
        setAppState(prev => ({ ...prev, verbose: !prev.verbose }))
      },
      'app:toggleTodos': handleToggleTodos,
      'app:toggleTeammatePreview': () => {
        setAppState(prev => ({
          ...prev,
          expandedView:
            prev.expandedView === 'teammates' ? 'none' : 'teammates',
        }))
      },
      'app:redraw': () => {
        setRedrawTick(t => t + 1)
      },
      'history:search': () => {
        setActiveModal('history')
      },
      'app:globalSearch': () => {
        setActiveModal('search')
      },
      'app:quickOpen': () => {
        setActiveModal('quick_open')
      },
    },
    { context: 'Global', isActive: !hasBlockingOverlay },
  )

  const commandActionHandlers = useMemo(() => {
    const map: Record<string, () => void> = {}
    for (const cmd of commands) {
      map[`command:${cmd.name}`] = () => {
        void handleUserSubmit(`/${cmd.name}`)
      }
    }
    return map
  }, [commands, handleUserSubmit])

  useCommandKeybindings(commandActionHandlers, {
    context: 'Chat',
    isActive: !hasBlockingOverlay && !isLoading,
  })

  const handleRestoreCode = useCallback(
    async (target: UserMessage) => {
      await fileHistoryRewind(
        updater =>
          setAppState(prev => ({
            ...prev,
            fileHistory: updater(prev.fileHistory),
          })),
        target.uuid,
      )
      appendSystemInfo(`Restored code to checkpoint ${target.uuid}.`)
    },
    [setAppState, appendSystemInfo],
  )

  const handleRestoreMessage = useCallback(
    async (target: UserMessage) => {
      const idx = messagesRef.current.findIndex(m => m.uuid === target.uuid)
      const sliced = idx >= 0 ? messagesRef.current.slice(0, idx) : []
      setMessages(() => sliced)
      engineRef.current?.setMessages(sliced)
      const { text } = textForResubmit(target)
      if (text) {
        setInput(text)
      }
    },
    [setMessages],
  )

  const handleSummarizeFrom = useCallback(
    async (
      target: UserMessage,
      feedback?: string,
      direction?: PartialCompactDirection,
    ) => {
      const cacheSafeParams = getLastCacheSafeParams()
      if (!cacheSafeParams) {
        throw new Error('No active session context available for summarization.')
      }
      const result = await partialCompactConversation(
        messagesRef.current,
        target,
        {
          abortController: new AbortController(),
          messages: messagesRef.current,
          readFileState: engineRef.current?.getReadFileState(),
          getAppState: () => store.getState(),
          setAppState,
        },
        cacheSafeParams,
        { userFeedback: feedback, direction },
      )
      const next: Message[] = [
        result.boundaryMarker,
        ...result.summaryMessages,
        ...(result.messagesToKeep ?? []),
        ...result.attachments,
        ...result.hookResults,
      ]
      setMessages(() => next)
      engineRef.current?.setMessages(next)
      appendSystemInfo('Summarized conversation segment.')
    },
    [setAppState, setMessages, store, appendSystemInfo],
  )

  const overlayNode: React.ReactNode = pendingRequest ? (
    <PermissionRequest
      request={pendingRequest}
      width={columns}
      onResolve={resolvePendingRequest}
    />
  ) : activeWorkerPerm ? (
    <WorkerPendingPermission
      requestId={activeWorkerPerm.requestId}
      workerName={activeWorkerPerm.workerName}
      workerColor={activeWorkerPerm.workerColor}
      host={activeWorkerPerm.host}
      queueCount={workerPermQueue.length}
      width={Math.max(40, columns - 4)}
      onApprove={() => {
        void resolveLeaderSandboxPermission({
          requestId: activeWorkerPerm.requestId,
          allow: true,
          setAppState,
          teamName: getTeamName(),
        })
      }}
      onDeny={() => {
        void resolveLeaderSandboxPermission({
          requestId: activeWorkerPerm.requestId,
          allow: false,
          setAppState,
          teamName: getTeamName(),
        })
      }}
    />
  ) : activeDiskWorkerPerm ? (
    <WorkerPendingPermission
      requestId={activeDiskWorkerPerm.requestId}
      workerName={activeDiskWorkerPerm.workerName ?? 'worker'}
      workerColor={activeDiskWorkerPerm.workerColor}
      toolName={activeDiskWorkerPerm.toolName}
      description={activeDiskWorkerPerm.description}
      width={Math.max(40, columns - 4)}
      onApprove={() => {
        if (activeDiskWorkerPerm.requestId) {
          void resolvePermission(
            activeDiskWorkerPerm.requestId,
            { decision: 'approved', resolvedBy: 'leader' },
            activeDiskWorkerPerm.teamName ?? getTeamName(),
          )
        }
        setAppState(prev => ({
          ...prev,
          pendingWorkerRequest: null,
        }))
      }}
      onDeny={() => {
        if (activeDiskWorkerPerm.requestId) {
          void resolvePermission(
            activeDiskWorkerPerm.requestId,
            {
              decision: 'rejected',
              resolvedBy: 'leader',
              feedback: 'Denied by leader.',
            },
            activeDiskWorkerPerm.teamName ?? getTeamName(),
          )
        }
        setAppState(prev => ({
          ...prev,
          pendingWorkerRequest: null,
        }))
      }}
    />
  ) : activeElicitation ? (
    <ElicitationDialog
      event={activeElicitation}
      onDone={() => {
        setAppState(prev => ({
          ...prev,
          elicitation: {
            queue: prev.elicitation.queue.slice(1),
          },
        }))
      }}
    />
  ) : activeCommandOverlay ? (
    activeCommandOverlay
  ) : lspRecommendationOverlay ? (
    lspRecommendationOverlay
  ) : activeModal === 'rewind' ? (
    <MessageSelector
      messages={messages}
      onPreRestore={() => {}}
      onRestoreCode={handleRestoreCode}
      onRestoreMessage={handleRestoreMessage}
      onSummarize={handleSummarizeFrom}
      onClose={() => setActiveModal('none')}
      width={Math.max(40, columns - 4)}
    />
  ) : activeModal === 'history' ? (
    <HistorySearchDialog
      entries={historyEntries}
      onAccept={(display, executeNow) => {
        setActiveModal('none')
        if (executeNow) void handleUserSubmit(display)
        else setInput(display)
      }}
      onCancel={() => setActiveModal('none')}
    />
  ) : activeModal === 'search' ? (
    <GlobalSearchDialog
      messages={messages}
      cwd={cwd}
      onSelectMessageIndex={idx => {
        setActiveModal('none')
        setStickyBottom(false)
        setJumpToIndex(idx)
      }}
      onInsertFileRef={ref => {
        setActiveModal('none')
        setInput(
          prev => `${prev}${prev && !prev.endsWith(' ') ? ' ' : ''}${ref} `,
        )
      }}
      onCancel={() => setActiveModal('none')}
    />
  ) : activeModal === 'quick_open' ? (
    <QuickOpenDialog
      fileEngine={fileEngine}
      cwd={cwd}
      onSelectFile={filePath => {
        setActiveModal('none')
        setInput(
          prev =>
            `${prev}${prev && !prev.endsWith(' ') ? ' ' : ''}@${filePath} `,
        )
      }}
      onSelectRawPath={filePath => {
        setActiveModal('none')
        setInput(
          prev =>
            `${prev}${prev && !prev.endsWith(' ') ? ' ' : ''}${filePath} `,
        )
      }}
      onCancel={() => setActiveModal('none')}
    />
  ) : activeModal === 'model' ? (
    <ModelPicker
      currentModel={mainLoopModel}
      onSelect={modelId => {
        setActiveModal('none')
        setAppState(prev => ({
          ...prev,
          mainLoopModelForSession: modelId,
        }))
        appendSystemInfo(`Model switched to ${modelId}.`)
      }}
      onCancel={() => setActiveModal('none')}
    />
  ) : activeModal === 'tasks' ? (
    <BackgroundTasksDialog onDone={() => setActiveModal('none')} />
  ) : null

  const viewportHeight = Math.max(6, rows - 8)

  const scrollableSlot = (
    <Box flexDirection="column" width={columns}>
      <LogoV2
        model={mainLoopModel}
        cwd={cwd}
        permissionMode={permissionMode}
        compact={startedWithMessages || rows < 16}
        fullscreen={fullscreen}
      />
      <Messages
        messages={messages}
        columns={columns}
        viewportHeight={viewportHeight}
        scrollRef={scrollRef}
        scrollTop={scrollTop}
        stickyBottom={stickyBottom}
        fullscreen={fullscreen}
        streamingMessageUuid={streamingUuid}
        verbose={verbose}
        jumpToIndex={jumpToIndex}
        tools={mergedTools}
      />
      {isLoading && !pendingRequest ? (
        <Box marginTop={1} flexDirection="column">
          <Spinner
            mode={spinnerState?.mode ?? 'thinking'}
            startTimeMs={spinnerState?.startTimeMs}
            lastActivityAtMs={spinnerState?.lastActivityAtMs}
            tokenCount={spinnerState?.tokenCount}
            thinkingStatus={spinnerState?.thinkingStatus}
          />
          <SessionBackgroundHint isLoading={isLoading} />
        </Box>
      ) : null}
    </Box>
  )

  const displayedTodoItems = useMemo<TodoTaskItem[]>(() => {
    if (todoItems.length > 0) return todoItems
    const fallbackList =
      sessionTodosMap[getSessionId()] ?? Object.values(sessionTodosMap)[0] ?? []
    return fallbackList.map((item, idx) => ({
      id: item.id ?? String(idx + 1),
      subject: item.content,
      activeForm: item.activeForm,
      status: item.status,
    }))
  }, [todoItems, sessionTodosMap])

  const bottomSlot = hasBlockingOverlay ? null : (
    <Box flexDirection="column" width={columns}>
      {expandedView === 'tasks' ? (
        <TaskListV2 tasks={displayedTodoItems} isStandalone={true} />
      ) : null}
      <StatusNotices notices={notices} />
      <PromptInput
        value={input}
        onChange={setInput}
        onSubmit={val => void handleUserSubmit(val)}
        commands={commands}
        fileEngine={fileEngine}
        historyEntries={historyEntries}
        queuedItems={queue.items}
        permissionMode={permissionMode}
        vimEnabled={vimEnabled}
        fastMode={fastMode}
        model={mainLoopModel}
        statusLineCommand={statusLineCommand}
        usedTokens={usedTokens}
        contextWindow={contextWindow}
        fullscreen={fullscreen}
        isLoading={isLoading}
        isActive={!hasBlockingOverlay}
        columns={columns}
        cwd={cwd}
        exitMessage={exitPending}
        onCyclePermissionMode={handleCyclePermissionMode}
        onOpenHistorySearch={() => setActiveModal('history')}
        onOpenModelPicker={() => setActiveModal('model')}
        onToggleFastMode={() =>
          setAppState(prev => ({ ...prev, fastMode: !prev.fastMode }))
        }
        onToggleThinking={() =>
          setAppState(prev => ({
            ...prev,
            thinkingEnabled: !prev.thinkingEnabled,
          }))
        }
        onOpenBackgroundTasks={
          hasBackgroundTasks ? () => setActiveModal('tasks') : undefined
        }
        onKillBackgroundAgents={handleKillBackgroundAgents}
      />
    </Box>
  )

  return (
    <ExpandShellOutputProvider expanded={verbose}>
      <MCPConnectionManager
        dynamicMcpConfig={
          skipHooks || process.env.NODE_ENV === 'test' ? {} : undefined
        }
        strictMcpConfig={skipHooks || process.env.NODE_ENV === 'test'}
      >
        <ReplGlobalKeyHandler onInput={handleGlobalKeyInput} />
        <ScrollKeybindingHandler
          scrollRef={scrollRef}
          viewportHeight={viewportHeight}
          isActive={fullscreen && !hasBlockingOverlay}
          onScrollChange={(top, sticky) => {
            setScrollTop(top)
            setStickyBottom(sticky)
          }}
        />
        <FullscreenLayout
          scrollRef={scrollRef}
          stickyBottom={stickyBottom}
          fullscreen={fullscreen}
          scrollable={scrollableSlot}
          bottom={bottomSlot}
          overlay={overlayNode}
        />
      </MCPConnectionManager>
    </ExpandShellOutputProvider>
  )
}
