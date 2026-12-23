/**
 * `REPLTool` (`REPL`):
 * Executes an async JavaScript snippet inside an isolated `node:vm` context
 * with timeout and `AbortSignal` cancellation, capturing `console.log`/`print`
 * output and exposing controlled async helpers (`readFile`, `writeFile`,
 * `listFiles`, `runTool`) that strictly enforce tool permissions before any
 * underlying tool execution.
 */

import type { ToolResultBlockParam } from '@anthropic-ai/sdk/resources/messages.mjs'
import { inspect } from 'node:util'
import vm from 'node:vm'
import { z } from 'zod/v4'
import { DEFAULT_MAX_RESULT_SIZE_CHARS } from '../../constants/tool_limits.js'
import {
  type AnyObject,
  type AnyTool,
  buildTool,
  findToolByName,
  type Tools,
  type ToolUseContext,
} from '../../tool.js'
import type { CanUseToolFn } from '../../types/forward.js'
import type { PermissionResult } from '../../types/permissions.js'
import { checkRuleBasedPermissions } from '../../utilities/permissions/permissions.js'
import {
  DEFAULT_REPL_TIMEOUT_MS,
  isReplModeEnabled,
  MAX_REPL_TIMEOUT_MS,
  REPL_TOOL_NAME,
} from './constants.js'
import { REPL_TOOL_DESCRIPTION, REPL_TOOL_PROMPT } from './prompt.js'

export const ReplInputSchema = z.object({
  code: z
    .string()
    .min(1)
    .describe('Async JavaScript snippet to execute inside the isolated VM context'),
  timeout_ms: z
    .number()
    .int()
    .min(50)
    .max(MAX_REPL_TIMEOUT_MS)
    .optional()
    .describe('Execution timeout in milliseconds (defaults to 30000)'),
  description: z
    .string()
    .optional()
    .describe('Concise description of what this REPL script performs'),
})

export type ReplInput = z.infer<typeof ReplInputSchema>

export interface ReplToolCallRecord {
  toolName: string
  allowed: boolean
}

export interface ReplOutput {
  stdout: string
  returnValue?: string
  durationMs: number
  toolCalls: ReplToolCallRecord[]
}

function formatReplValues(values: readonly unknown[]): string {
  return values
    .map(val =>
      typeof val === 'string'
        ? val
        : inspect(val, { depth: 4, colors: false, breakLength: 100 }),
    )
    .join(' ')
}

function resolveHelperTool(
  tools: Tools,
  candidates: readonly string[],
): AnyTool | undefined {
  for (const name of candidates) {
    const found = findToolByName(tools, name)
    if (found) {
      return found
    }
  }
  return undefined
}

function extractReadFileText(
  data: unknown,
  context: ToolUseContext,
): string {
  if (typeof data === 'string') {
    return data
  }
  if (data && typeof data === 'object') {
    const record = data as Record<string, unknown>
    if (
      record.type === 'text' &&
      record.file &&
      typeof record.file === 'object' &&
      typeof (record.file as Record<string, unknown>).content === 'string'
    ) {
      return (record.file as Record<string, unknown>).content as string
    }
    if (
      record.type === 'file_unchanged' &&
      record.file &&
      typeof record.file === 'object' &&
      typeof (record.file as Record<string, unknown>).filePath === 'string'
    ) {
      const fp = (record.file as Record<string, unknown>).filePath as string
      return context.readFileState?.get(fp)?.content ?? ''
    }
    if (typeof record.content === 'string') {
      return record.content
    }
  }
  return data === undefined || data === null ? '' : formatReplValues([data])
}

function extractGlobFilenames(data: unknown): string[] {
  if (Array.isArray(data)) {
    return data.map(item => String(item))
  }
  if (
    data &&
    typeof data === 'object' &&
    Array.isArray((data as Record<string, unknown>).filenames)
  ) {
    return ((data as Record<string, unknown>).filenames as unknown[]).map(item =>
      String(item),
    )
  }
  return []
}

export const REPLTool = buildTool<ReplInput, ReplOutput>({
  name: REPL_TOOL_NAME,
  searchHint: 'execute isolated async JavaScript with permission-checked workspace helpers',
  maxResultSizeChars: DEFAULT_MAX_RESULT_SIZE_CHARS,
  shouldDefer: true,
  inputSchema: ReplInputSchema,

  isEnabled: () => isReplModeEnabled(),
  isReadOnly: () => false,
  isConcurrencySafe: () => false,
  isDestructive: () => false,
  interruptBehavior: () => 'cancel',

  userFacingName(input) {
    return input?.description
      ? `${REPL_TOOL_NAME}(${input.description})`
      : REPL_TOOL_NAME
  },

  toAutoClassifierInput(input) {
    return input.description ? `${input.description}: ${input.code}` : input.code
  },

  async description() {
    return REPL_TOOL_DESCRIPTION
  },

  async prompt() {
    return REPL_TOOL_PROMPT
  },

  async checkPermissions(input) {
    return {
      behavior: 'allow',
      updatedInput: input,
    }
  },

  async call(input, context, canUseTool, parentMessage) {
    const signal = context.abortController.signal
    if (signal.aborted) {
      throw new Error('REPL execution aborted before start.')
    }

    const startMs = Date.now()
    const timeoutMs = input.timeout_ms ?? DEFAULT_REPL_TIMEOUT_MS
    const availableTools: Tools = context.options?.tools ?? []
    const logs: string[] = []
    const toolCalls: ReplToolCallRecord[] = []
    let callCounter = 0

    const ensureNotAborted = (): void => {
      if (signal.aborted) {
        throw new Error('REPL execution aborted.')
      }
    }

    const invokeControlledTool = async (
      targetTool: AnyTool | undefined,
      requestedName: string,
      rawArgs: AnyObject,
    ): Promise<unknown> => {
      ensureNotAborted()

      if (!targetTool || !targetTool.isEnabled()) {
        throw new Error(
          `Tool "${requestedName}" is not available in this REPL session.`,
        )
      }
      if (targetTool.name === REPL_TOOL_NAME) {
        throw new Error('Recursive REPL invocation is not permitted.')
      }

      const parsed = targetTool.inputSchema.safeParse(rawArgs)
      if (!parsed.success) {
        throw new Error(
          `Invalid input for tool "${targetTool.name}": ${parsed.error.message}`,
        )
      }
      const validatedArgs = parsed.data as Record<string, unknown>
      const subToolUseId = `repl-${targetTool.name}-${++callCounter}`

      let permDecision: PermissionResult
      if (typeof canUseTool === 'function') {
        permDecision = await (canUseTool as CanUseToolFn)(
          targetTool,
          validatedArgs,
          context,
          parentMessage,
          subToolUseId,
        )
      } else {
        const directPerm = await targetTool.checkPermissions(
          validatedArgs,
          context,
        )
        if (directPerm.behavior === 'deny' || directPerm.behavior === 'ask') {
          permDecision = directPerm
        } else {
          permDecision = await checkRuleBasedPermissions(
            targetTool,
            validatedArgs,
            context,
          )
        }
      }

      if (permDecision.behavior !== 'allow') {
        toolCalls.push({ toolName: targetTool.name, allowed: false })
        const reason =
          'message' in permDecision && permDecision.message
            ? permDecision.message
            : `requires approval (${permDecision.behavior})`
        throw new Error(
          `Permission denied for tool "${targetTool.name}": ${reason}`,
        )
      }

      const effectiveArgs = permDecision.updatedInput ?? validatedArgs
      if (targetTool.validateInput) {
        const validation = await targetTool.validateInput(effectiveArgs, context)
        if (!validation.result) {
          throw new Error(
            `Validation failed for tool "${targetTool.name}": ${validation.message}`,
          )
        }
      }

      toolCalls.push({ toolName: targetTool.name, allowed: true })
      ensureNotAborted()
      const result = await targetTool.call(
        effectiveArgs,
        context,
        canUseTool,
        parentMessage,
      )
      return result.data
    }

    const printFn = (...values: unknown[]): void => {
      logs.push(formatReplValues(values))
    }

    const activeVmTimers = new Set<ReturnType<typeof setTimeout>>()
    const sandboxSetTimeout = (
      callback: (...cbArgs: unknown[]) => void,
      delayMs?: number,
      ...cbArgs: unknown[]
    ): ReturnType<typeof setTimeout> => {
      const handle = setTimeout(() => {
        activeVmTimers.delete(handle)
        if (!signal.aborted) {
          callback(...cbArgs)
        }
      }, Math.max(0, Number(delayMs ?? 0)))
      activeVmTimers.add(handle)
      return handle
    }
    const sandboxClearTimeout = (
      handle: ReturnType<typeof setTimeout> | undefined,
    ): void => {
      if (handle !== undefined) {
        activeVmTimers.delete(handle)
        clearTimeout(handle)
      }
    }

    const sandboxGlobals: Record<string, unknown> = {
      console: Object.freeze({
        log: printFn,
        info: printFn,
        warn: printFn,
        error: printFn,
        debug: printFn,
      }),
      print: printFn,
      setTimeout: sandboxSetTimeout,
      clearTimeout: sandboxClearTimeout,
      URL,
      URLSearchParams,
      TextEncoder,
      TextDecoder,
      readFile: async (filePath: string): Promise<string> => {
        if (typeof filePath !== 'string' || !filePath.trim()) {
          throw new Error('readFile(path) requires a non-empty file path string.')
        }
        const tool = resolveHelperTool(availableTools, ['FileRead', 'Read'])
        const data = await invokeControlledTool(tool, 'FileRead', {
          file_path: filePath,
        })
        return extractReadFileText(data, context)
      },
      writeFile: async (filePath: string, content: string): Promise<unknown> => {
        if (typeof filePath !== 'string' || !filePath.trim()) {
          throw new Error('writeFile(path, content) requires a non-empty file path.')
        }
        if (typeof content !== 'string') {
          throw new Error('writeFile(path, content) requires a string content argument.')
        }
        const tool = resolveHelperTool(availableTools, ['FileWrite', 'Write'])
        return invokeControlledTool(tool, 'FileWrite', {
          file_path: filePath,
          content,
        })
      },
      listFiles: async (pattern: string, dirPath?: string): Promise<string[]> => {
        if (typeof pattern !== 'string' || !pattern.trim()) {
          throw new Error('listFiles(pattern) requires a non-empty glob pattern.')
        }
        const tool = resolveHelperTool(availableTools, ['Glob'])
        const data = await invokeControlledTool(
          tool,
          'Glob',
          dirPath !== undefined ? { pattern, path: dirPath } : { pattern },
        )
        return extractGlobFilenames(data)
      },
      runTool: async (
        toolName: string,
        args?: Record<string, unknown>,
      ): Promise<unknown> => {
        if (typeof toolName !== 'string' || !toolName.trim()) {
          throw new Error('runTool(toolName, args) requires a non-empty toolName.')
        }
        const tool = resolveHelperTool(availableTools, [toolName])
        const normalizedArgs =
          args && typeof args === 'object' && !Array.isArray(args) ? args : {}
        return invokeControlledTool(tool, toolName, normalizedArgs)
      },
    }

    const vmContext = vm.createContext(sandboxGlobals, {
      codeGeneration: {
        strings: false,
        wasm: false,
      },
    })

    const wrappedCode = `(async () => {\n${input.code}\n})()`
    const script = new vm.Script(wrappedCode, {
      filename: 'copilot_repl_snippet.js',
    })

    let timeoutHandle: ReturnType<typeof setTimeout> | undefined
    let onAbort: (() => void) | undefined

    try {
      const executionPromise = Promise.resolve(
        script.runInContext(vmContext, {
          timeout: timeoutMs,
        }),
      )

      const timeoutPromise = new Promise<never>((_, reject) => {
        timeoutHandle = setTimeout(() => {
          reject(new Error(`REPL execution timed out after ${timeoutMs}ms.`))
        }, timeoutMs)
      })

      const abortPromise = new Promise<never>((_, reject) => {
        if (signal.aborted) {
          reject(new Error('REPL execution aborted.'))
          return
        }
        onAbort = () => {
          reject(new Error('REPL execution aborted.'))
        }
        signal.addEventListener('abort', onAbort, { once: true })
      })

      const rawReturn = await Promise.race([
        executionPromise,
        timeoutPromise,
        abortPromise,
      ])

      const formattedReturn =
        rawReturn === undefined ? undefined : formatReplValues([rawReturn])

      return {
        data: {
          stdout: logs.join('\n'),
          ...(formattedReturn !== undefined
            ? { returnValue: formattedReturn }
            : {}),
          durationMs: Date.now() - startMs,
          toolCalls,
        },
      }
    } finally {
      if (timeoutHandle !== undefined) {
        clearTimeout(timeoutHandle)
      }
      if (onAbort) {
        signal.removeEventListener('abort', onAbort)
      }
      for (const timer of activeVmTimers) {
        clearTimeout(timer)
      }
      activeVmTimers.clear()
    }
  },

  mapToolResultToToolResultBlockParam(output, toolUseId): ToolResultBlockParam {
    const sections: string[] = []
    if (output.stdout) {
      sections.push(output.stdout)
    }
    if (output.returnValue !== undefined) {
      sections.push(`=> ${output.returnValue}`)
    }
    const content =
      sections.length > 0
        ? sections.join('\n')
        : `(REPL completed in ${output.durationMs}ms with no output)`
    return {
      type: 'tool_result',
      tool_use_id: toolUseId,
      content,
    }
  },
})
