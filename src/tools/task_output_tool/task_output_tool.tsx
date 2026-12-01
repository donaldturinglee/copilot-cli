/**
 * `TaskOutputTool` (`TaskOutput`, aliases `['AgentOutputTool', 'BashOutputTool']`):
 * Retrieves output and status for running or terminal background tasks, supporting
 * both blocking (`block: true` with `timeout`) and non-blocking (`block: false`)
 * modes via `getTaskOutput` and `formatTaskOutput`.
 */

import type { ToolResultBlockParam } from '@anthropic-ai/sdk/resources/messages.mjs'
import React from 'react'
import { z } from 'zod/v4'
import { ThemedText } from '../../components/design_system/themed_text.js'
import { FallbackToolUseErrorMessage } from '../../components/fallback_tool_use_error_message.js'
import { FallbackToolUseRejectedMessage } from '../../components/fallback_tool_use_rejected_message.js'
import { MessageResponse } from '../../components/message_response.js'
import { Box, Text } from '../../ink.js'
import { useShortcutDisplay } from '../../keybindings/use_shortcut_display.js'
import type { AppState } from '../../state/app_state_store.js'
import { isTerminalTaskStatus, type TaskType } from '../../task.js'
import {
  isLocalAgentTask,
  isLocalShellTask,
  isRemoteAgentTask,
  type TaskState,
} from '../../tasks/types.js'
import { buildTool, type Tool, type ToolDef } from '../../tool.js'
import type { TaskOutputProgress } from '../../types/tools.js'
import { AbortError } from '../../utilities/errors.js'
import { lazySchema } from '../../utilities/lazy_schema.js'
import { semanticBoolean } from '../../utilities/semantic_boolean.js'
import { sleep } from '../../utilities/sleep.js'
import { jsonParse } from '../../utilities/slow_operations.js'
import { countCharInString } from '../../utilities/string_utils.js'
import {
  flushTaskOutput,
  getTaskOutput,
} from '../../utilities/task/disk_output.js'
import { updateTaskState } from '../../utilities/task/framework.js'
import { formatTaskOutput } from '../../utilities/task/output_formatting.js'
import { TASK_OUTPUT_TOOL_NAME } from './constants.js'

export type { TaskOutputProgress as Progress } from '../../types/tools.js'

const POLL_WAIT_INTERVAL_MS = 50

const getInputSchema = lazySchema(() =>
  z.strictObject({
    task_id: z.string().describe('The task ID to get output from'),
    block: semanticBoolean(z.boolean().default(true)).describe(
      'Whether to wait for completion',
    ),
    timeout: z
      .number()
      .min(0)
      .max(600_000)
      .default(30_000)
      .describe('Max wait time in ms'),
  }),
)

export type TaskOutputToolInput = z.infer<ReturnType<typeof getInputSchema>>

export type TaskOutputSnapshot = {
  task_id: string
  task_type: TaskType
  status: string
  description: string
  output: string
  exitCode?: number | null
  error?: string
  prompt?: string
  result?: string
}

export type TaskOutputToolOutput = {
  retrieval_status: 'success' | 'timeout' | 'not_ready'
  task: TaskOutputSnapshot | null
}

function extractAgentResultText(
  content: ReadonlyArray<{ type: string; text?: string }>,
): string {
  const parts: string[] = []
  for (const block of content) {
    if (block.type === 'text' && typeof block.text === 'string') {
      parts.push(block.text)
    }
  }
  return parts.join('\n')
}

async function getTaskOutputData(
  rawTaskEntry: AppState['tasks'][string],
): Promise<TaskOutputSnapshot> {
  const rawTask = rawTaskEntry as unknown as TaskState
  await flushTaskOutput(rawTask.id)

  let rawOutput = ''
  if (isLocalShellTask(rawTask)) {
    const taskOutputObj = rawTask.shellCommand?.taskOutput
    if (taskOutputObj) {
      await taskOutputObj.flush()
    }
    const diskText = await getTaskOutput(rawTask.id)
    if (diskText) {
      rawOutput = diskText
    } else if (taskOutputObj) {
      const stdout = await taskOutputObj.getStdout()
      const stderr = taskOutputObj.getStderr()
      rawOutput = [stdout, stderr].filter(Boolean).join('\n')
    }
  } else {
    rawOutput = await getTaskOutput(rawTask.id)
  }

  const formattedOutput = formatTaskOutput(rawOutput, rawTask.id).content
  const description =
    typeof rawTask.description === 'string' ? rawTask.description : rawTask.id

  const baseSnapshot: TaskOutputSnapshot = {
    task_id: rawTask.id,
    task_type: rawTask.type,
    status: rawTask.status,
    description,
    output: formattedOutput,
  }

  if (isLocalShellTask(rawTask)) {
    return {
      ...baseSnapshot,
      exitCode: rawTask.result?.code ?? null,
    }
  }

  if (isLocalAgentTask(rawTask)) {
    const cleanResult = rawTask.result
      ? extractAgentResultText(
          rawTask.result.content as unknown as ReadonlyArray<{
            type: string
            text?: string
          }>,
        )
      : undefined
    const resolvedText = cleanResult
      ? formatTaskOutput(cleanResult, rawTask.id).content
      : formattedOutput
    return {
      ...baseSnapshot,
      prompt: rawTask.prompt,
      result: resolvedText,
      output: resolvedText,
      error: rawTask.error,
    }
  }

  if (isRemoteAgentTask(rawTask)) {
    return {
      ...baseSnapshot,
      prompt: rawTask.command,
    }
  }

  return baseSnapshot
}

async function waitForTaskCompletion(
  taskId: string,
  getAppState: () => AppState,
  timeoutMs: number,
  abortController?: AbortController,
): Promise<TaskState | null> {
  const startTime = Date.now()

  while (true) {
    if (abortController?.signal.aborted) {
      throw new AbortError()
    }

    const currentEntry = getAppState().tasks?.[taskId]
    if (!currentEntry) {
      return null
    }
    const current = currentEntry as unknown as TaskState

    if (isTerminalTaskStatus(current.status)) {
      return current
    }

    const elapsed = Date.now() - startTime
    if (elapsed >= timeoutMs) {
      return current
    }

    const sleepMs = Math.min(POLL_WAIT_INTERVAL_MS, timeoutMs - elapsed)
    await sleep(sleepMs)
  }
}

const taskOutputToolDef: ToolDef<
  TaskOutputToolInput,
  TaskOutputToolOutput,
  TaskOutputProgress
> = {
  name: TASK_OUTPUT_TOOL_NAME,
  searchHint: 'read output/logs from a background task',
  maxResultSizeChars: 100_000,
  shouldDefer: true,
  aliases: ['AgentOutputTool', 'BashOutputTool'],

  userFacingName() {
    return 'Task Output'
  },

  get inputSchema() {
    return getInputSchema()
  },

  async description() {
    return '[Deprecated] — prefer Read on the task output file path'
  },

  isConcurrencySafe(input) {
    return this.isReadOnly?.(input) ?? true
  },

  isEnabled() {
    return true
  },

  isReadOnly() {
    return true
  },

  toAutoClassifierInput(input) {
    return input.task_id
  },

  async prompt() {
    return `DEPRECATED: Prefer using the Read tool on the task's output file path instead. Background tasks return their output file path in the tool result, and you receive a <task-notification> with the same path when the task completes — Read that file directly.

- Retrieves output from a running or completed task (background shell, agent, or remote session)
- Takes a task_id parameter identifying the task
- Returns the task output along with status information
- Use block=true (default) to wait for task completion
- Use block=false for non-blocking check of current status
- Task IDs can be found using the /tasks command
- Works with all task types: background shells, async agents, and remote sessions`
  },

  async validateInput({ task_id }, context) {
    if (!task_id) {
      return {
        result: false,
        message: 'Task ID is required',
        errorCode: 1,
      }
    }
    const appState = context.getAppState?.()
    const task = appState?.tasks?.[task_id]
    if (!task) {
      return {
        result: false,
        message: `No task found with ID: ${task_id}`,
        errorCode: 2,
      }
    }
    return { result: true }
  },

  async call(input, toolUseContext, _canUseTool, _parentMessage, onProgress) {
    const { task_id, block = true, timeout = 30_000 } = input
    const getAppState = toolUseContext.getAppState
    const setAppState = toolUseContext.setAppState

    if (!getAppState) {
      throw new Error(`No task found with ID: ${task_id}`)
    }

    const initialTaskEntry = getAppState().tasks?.[task_id]
    if (!initialTaskEntry) {
      throw new Error(`No task found with ID: ${task_id}`)
    }
    const initialTask = initialTaskEntry as unknown as TaskState

    if (!block) {
      if (isTerminalTaskStatus(initialTask.status)) {
        if (setAppState) {
          updateTaskState(task_id, setAppState, t =>
            t.notified ? t : { ...t, notified: true },
          )
        }
        return {
          data: {
            retrieval_status: 'success',
            task: await getTaskOutputData(initialTask),
          },
        }
      }
      return {
        data: {
          retrieval_status: 'not_ready',
          task: await getTaskOutputData(initialTask),
        },
      }
    }

    if (!isTerminalTaskStatus(initialTask.status) && onProgress) {
      onProgress({
        toolUseId: `task-output-waiting-${Date.now()}`,
        data: {
          type: 'waiting_for_task',
          taskDescription:
            typeof initialTask.description === 'string'
              ? initialTask.description
              : initialTask.id,
          taskType: initialTask.type,
        },
      })
    }

    const completedTask = await waitForTaskCompletion(
      task_id,
      getAppState,
      timeout,
      toolUseContext.abortController,
    )

    if (!completedTask) {
      return {
        data: {
          retrieval_status: 'timeout',
          task: null,
        },
      }
    }

    if (!isTerminalTaskStatus(completedTask.status)) {
      return {
        data: {
          retrieval_status: 'timeout',
          task: await getTaskOutputData(completedTask),
        },
      }
    }

    if (setAppState) {
      updateTaskState(task_id, setAppState, t =>
        t.notified ? t : { ...t, notified: true },
      )
    }

    return {
      data: {
        retrieval_status: 'success',
        task: await getTaskOutputData(completedTask),
      },
    }
  },

  mapToolResultToToolResultBlockParam(
    data,
    toolUseID,
  ): ToolResultBlockParam {
    const parts: string[] = [
      `<retrieval_status>${data.retrieval_status}</retrieval_status>`,
    ]

    if (data.task) {
      parts.push(`<task_id>${data.task.task_id}</task_id>`)
      parts.push(`<task_type>${data.task.task_type}</task_type>`)
      parts.push(`<status>${data.task.status}</status>`)

      if (data.task.exitCode !== undefined && data.task.exitCode !== null) {
        parts.push(`<exit_code>${data.task.exitCode}</exit_code>`)
      }

      if (data.task.output?.trim()) {
        const { content } = formatTaskOutput(
          data.task.output,
          data.task.task_id,
        )
        parts.push(`<output>\n${content.trimEnd()}\n</output>`)
      }

      if (data.task.error) {
        parts.push(`<error>${data.task.error}</error>`)
      }
    }

    return {
      tool_use_id: toolUseID,
      type: 'tool_result',
      content: parts.join('\n\n'),
    }
  },

  renderToolUseMessage(input) {
    const { block = true } = input
    if (!block) {
      return 'non-blocking'
    }
    return ''
  },

  renderToolUseProgressMessage(progressMessages) {
    const lastProgress = progressMessages[progressMessages.length - 1]
    const progressData = lastProgress?.data
    return (
      <Box flexDirection="column">
        {progressData?.taskDescription ? (
          <Text>{`  ${progressData.taskDescription}`}</Text>
        ) : null}
        <Text>
          {'     Waiting for task '}
          <Text dimColor>(esc to give additional instructions)</Text>
        </Text>
      </Box>
    )
  },

  renderToolResultMessage(content, _progressMessages, options) {
    const verbose = Boolean(options?.verbose)
    return <TaskOutputResultDisplay content={content} verbose={verbose} />
  },

  renderToolUseRejectedMessage() {
    return <FallbackToolUseRejectedMessage toolName={TASK_OUTPUT_TOOL_NAME} />
  },

  renderToolUseErrorMessage(result) {
    const message =
      typeof result === 'string'
        ? result
        : result instanceof Error
          ? result.message
          : 'Failed to retrieve task output'
    return <FallbackToolUseErrorMessage message={message} />
  },
}

export const TaskOutputTool: Tool<
  TaskOutputToolInput,
  TaskOutputToolOutput,
  TaskOutputProgress
> = buildTool(taskOutputToolDef)

export function TaskOutputResultDisplay({
  content,
  verbose = false,
}: {
  content: string | TaskOutputToolOutput
  verbose?: boolean
}): React.ReactNode {
  const expandShortcut = useShortcutDisplay(
    'app:toggleTranscript',
    'Global',
    'ctrl+o',
  )
  const result: TaskOutputToolOutput =
    typeof content === 'string'
      ? (jsonParse(content) as TaskOutputToolOutput)
      : content

  if (!result.task) {
    return (
      <MessageResponse>
        <Text dimColor>No task output available</Text>
      </MessageResponse>
    )
  }

  const { task } = result
  // Keep TaskState imported for structural alignment
  const taskType: TaskState['type'] = task.task_type

  if (
    result.retrieval_status === 'timeout' ||
    result.retrieval_status === 'not_ready' ||
    task.status === 'running' ||
    task.status === 'pending'
  ) {
    return (
      <MessageResponse>
        <Text dimColor>Task is still running…</Text>
      </MessageResponse>
    )
  }

  if (taskType === 'local_bash') {
    const text = task.output.trimEnd()
    if (!text) {
      return (
        <MessageResponse>
          <Text dimColor>(No content)</Text>
        </MessageResponse>
      )
    }
    const lines = text.split('\n')
    const visible = verbose ? lines : lines.slice(-5)
    return (
      <MessageResponse>
        <Box flexDirection="column">
          {!verbose && lines.length > 5 ? (
            <Text dimColor>
              {`… +${lines.length - 5} lines (${expandShortcut} to expand)`}
            </Text>
          ) : null}
          <Text>{visible.join('\n')}</Text>
          {task.error ? <ThemedText color="error">{task.error}</ThemedText> : null}
        </Box>
      </MessageResponse>
    )
  }

  if (taskType === 'local_agent') {
    const body = task.result ?? task.output
    const lineCount = body ? countCharInString(body, '\n') + 1 : 0
    if (verbose) {
      return (
        <Box flexDirection="column">
          <Text>
            {task.description} ({lineCount} lines)
          </Text>
          <Box flexDirection="column" paddingLeft={2} marginTop={1}>
            {task.prompt ? <Text dimColor>{task.prompt}</Text> : null}
            {body ? (
              <Box marginTop={1}>
                <Text>{body}</Text>
              </Box>
            ) : null}
            {task.error ? (
              <Box flexDirection="column" marginTop={1}>
                <ThemedText color="error" bold>
                  Error:
                </ThemedText>
                <Box paddingLeft={2}>
                  <ThemedText color="error">{task.error}</ThemedText>
                </Box>
              </Box>
            ) : null}
          </Box>
        </Box>
      )
    }
    return (
      <MessageResponse>
        <Text dimColor>Read output ({expandShortcut} to expand)</Text>
      </MessageResponse>
    )
  }

  return (
    <Box flexDirection="column">
      <Text>
        {'  '}
        {task.description} [{task.status}]
      </Text>
      {task.output ? (
        verbose ? (
          <Box paddingLeft={4} marginTop={1}>
            <Text>{task.output}</Text>
          </Box>
        ) : (
          <Text dimColor>
            {'     '}({expandShortcut} to expand)
          </Text>
        )
      ) : null}
    </Box>
  )
}
