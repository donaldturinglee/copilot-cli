/**
 * `TestingPermissionTool` (`TestingPermission`):
 * Test-only fixture tool returning deterministic `'allow' | 'ask' | 'deny'`
 * `PermissionResult` outcomes from `checkPermissions` so permission flows,
 * interactive dialogs, and swarm delegation handlers can be deterministically
 * verified.
 */

import type { ToolResultBlockParam } from '@anthropic-ai/sdk/resources/messages.mjs'
import { z } from 'zod/v4'
import { DEFAULT_MAX_RESULT_SIZE_CHARS } from '../../constants/tool_limits.js'
import { buildTool } from '../../tool.js'
import type { PermissionResult } from '../../types/permissions.js'

export const TESTING_PERMISSION_TOOL_NAME = 'TestingPermission' as const

export const TestingPermissionInputSchema = z.object({
  behavior: z
    .enum(['allow', 'ask', 'deny'])
    .describe('Deterministic permission behavior returned by checkPermissions'),
  message: z
    .string()
    .optional()
    .describe('Optional custom prompt or denial message'),
  payload: z
    .string()
    .optional()
    .describe('Optional payload returned when the tool call executes'),
})

export type TestingPermissionInput = z.infer<typeof TestingPermissionInputSchema>

export interface TestingPermissionOutput {
  executed: true
  behavior: 'allow' | 'ask' | 'deny'
  payload?: string
}

export const TestingPermissionTool = buildTool<
  TestingPermissionInput,
  TestingPermissionOutput
>({
  name: TESTING_PERMISSION_TOOL_NAME,
  searchHint: 'deterministic permission test fixture tool',
  maxResultSizeChars: DEFAULT_MAX_RESULT_SIZE_CHARS,
  shouldDefer: true,
  inputSchema: TestingPermissionInputSchema,

  isEnabled: () =>
    process.env.NODE_ENV === 'test' ||
    Boolean(process.env.COPILOT_CLI_TESTING_TOOLS),
  isReadOnly: input => input.behavior === 'allow',
  isConcurrencySafe: () => true,
  isDestructive: () => false,
  interruptBehavior: () => 'cancel',

  toAutoClassifierInput(input) {
    return `${input.behavior}${input.payload ? `:${input.payload}` : ''}`
  },

  async description() {
    return 'Deterministic permission-flow testing tool (enabled only in test environments).'
  },

  async prompt() {
    return 'Testing-only tool that returns the requested allow/ask/deny permission decision from checkPermissions.'
  },

  async checkPermissions(
    input,
  ): Promise<PermissionResult<TestingPermissionInput>> {
    switch (input.behavior) {
      case 'allow':
        return {
          behavior: 'allow',
          updatedInput: input,
        }
      case 'ask':
        return {
          behavior: 'ask',
          message:
            input.message ?? 'TestingPermission requires explicit approval.',
          updatedInput: input,
        }
      case 'deny':
        return {
          behavior: 'deny',
          message:
            input.message ?? 'TestingPermission denied tool execution.',
          decisionReason: {
            type: 'other',
            reason: 'testing_permission_deny',
          },
        }
    }
  },

  async call(input) {
    return {
      data: {
        executed: true,
        behavior: input.behavior,
        ...(input.payload !== undefined ? { payload: input.payload } : {}),
      },
    }
  },

  mapToolResultToToolResultBlockParam(output, toolUseId): ToolResultBlockParam {
    return {
      type: 'tool_result',
      tool_use_id: toolUseId,
      content: output.payload
        ? `TestingPermission(${output.behavior}): ${output.payload}`
        : `TestingPermission(${output.behavior}) executed.`,
    }
  },
})
