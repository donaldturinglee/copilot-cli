/**
 * Bounded formatting for task output returned to the model via `TaskOutput`.
 */

import { validateBoundedIntEnvVar } from '../env_validation.js'
import { getTaskOutputPath } from './disk_output.js'

export const TASK_MAX_OUTPUT_UPPER_LIMIT = 160_000
export const TASK_MAX_OUTPUT_DEFAULT = 32_000

/**
 * Resolves the active maximum task output length (`TASK_MAX_OUTPUT_LENGTH`).
 */
export function getMaxTaskOutputLength(): number {
  const result = validateBoundedIntEnvVar(
    'TASK_MAX_OUTPUT_LENGTH',
    process.env.TASK_MAX_OUTPUT_LENGTH,
    TASK_MAX_OUTPUT_DEFAULT,
    TASK_MAX_OUTPUT_UPPER_LIMIT,
  )
  return result.effective
}

/**
 * Formats task output for model consumption, keeping the tail when truncated
 * and prepending the full disk path.
 */
export function formatTaskOutput(
  output: string,
  taskId: string,
): { content: string; wasTruncated: boolean } {
  const maxLen = getMaxTaskOutputLength()
  if (output.length <= maxLen) {
    return { content: output, wasTruncated: false }
  }
  const filePath = getTaskOutputPath(taskId)
  const header = `[Truncated. Full output: ${filePath}]\n\n`
  const availableSpace = Math.max(0, maxLen - header.length)
  const truncated = output.slice(-availableSpace)
  return { content: header + truncated, wasTruncated: true }
}
