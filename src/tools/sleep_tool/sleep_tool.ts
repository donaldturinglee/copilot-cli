/**
 * `SleepTool` (`Sleep`):
 * Asynchronous non-blocking wait tool that listens to
 * `context.abortController.signal` so cancellation wakes immediately without
 * leaking timers.
 */

import type { ToolResultBlockParam } from '@anthropic-ai/sdk/resources/messages.mjs'
import { z } from 'zod/v4'
import { DEFAULT_MAX_RESULT_SIZE_CHARS } from '../../constants/tool_limits.js'
import { buildTool } from '../../tool.js'

export const SLEEP_TOOL_NAME = 'Sleep' as const

export const SleepInputSchema = z.object({
  duration_seconds: z
    .number()
    .min(0.1)
    .max(3600)
    .describe('Duration to sleep in seconds (minimum 0.1, maximum 3600)'),
  reason: z
    .string()
    .optional()
    .describe('Optional reason explaining why the agent is waiting'),
})

export type SleepInput = z.infer<typeof SleepInputSchema>

export interface SleepOutput {
  sleptMs: number
  interrupted: boolean
  reason?: string
}

export const SleepTool = buildTool<SleepInput, SleepOutput>({
  name: SLEEP_TOOL_NAME,
  searchHint: 'pause execution asynchronously for a specified number of seconds',
  maxResultSizeChars: DEFAULT_MAX_RESULT_SIZE_CHARS,
  shouldDefer: true,
  inputSchema: SleepInputSchema,

  isReadOnly: () => true,
  isConcurrencySafe: () => true,
  isDestructive: () => false,
  interruptBehavior: () => 'cancel',

  userFacingName(input) {
    return input?.duration_seconds !== undefined
      ? `Sleep(${input.duration_seconds}s)`
      : SLEEP_TOOL_NAME
  },

  toAutoClassifierInput(input) {
    return `${input.duration_seconds}s${input.reason ? ` (${input.reason})` : ''}`
  },

  async description() {
    return 'Pause asynchronously for a bounded duration (0.1s–3600s), waking immediately if cancelled.'
  },

  async prompt() {
    return 'Use Sleep when waiting for an asynchronous background condition or rate window without busy-polling. Execution wakes immediately if interrupted.'
  },

  async checkPermissions(input) {
    return {
      behavior: 'allow',
      updatedInput: input,
    }
  },

  async call(input, context) {
    const signal = context.abortController.signal
    const durationMs = Math.round(input.duration_seconds * 1000)

    if (signal.aborted) {
      return {
        data: {
          sleptMs: 0,
          interrupted: true,
          ...(input.reason !== undefined ? { reason: input.reason } : {}),
        },
      }
    }

    const startMs = Date.now()
    const interrupted = await new Promise<boolean>(resolve => {
      let timer: ReturnType<typeof setTimeout> | undefined

      const onAbort = (): void => {
        if (timer !== undefined) {
          clearTimeout(timer)
          timer = undefined
        }
        resolve(true)
      }

      timer = setTimeout(() => {
        timer = undefined
        signal.removeEventListener('abort', onAbort)
        resolve(false)
      }, durationMs)

      signal.addEventListener('abort', onAbort, { once: true })
    })

    return {
      data: {
        sleptMs: Math.max(0, Date.now() - startMs),
        interrupted,
        ...(input.reason !== undefined ? { reason: input.reason } : {}),
      },
    }
  },

  mapToolResultToToolResultBlockParam(output, toolUseId): ToolResultBlockParam {
    const summary = output.interrupted
      ? `Sleep interrupted after ${output.sleptMs}ms.`
      : `Slept for ${output.sleptMs}ms.`
    return {
      type: 'tool_result',
      tool_use_id: toolUseId,
      content: output.reason ? `${summary} (${output.reason})` : summary,
    }
  },
})
