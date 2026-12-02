import { appendFileSync, mkdirSync } from 'fs'
import { dirname, join } from 'path'
import { getSessionId } from '../bootstrap/state.js'
import { getClaudeConfigHomeDir, isEnvTruthy } from '../utilities/env_utils.js'

export function writeInternalLogEvent(
  category: string,
  payload: Record<string, unknown>,
): void {
  if (!isEnvTruthy(process.env.COPILOT_CLI_INTERNAL_LOGGING)) {
    return
  }
  const filePath = join(
    getClaudeConfigHomeDir(),
    'logs',
    `internal-${getSessionId() || 'default'}.jsonl`,
  )
  try {
    mkdirSync(dirname(filePath), { recursive: true })
    appendFileSync(
      filePath,
      JSON.stringify({
        ts: new Date().toISOString(),
        category,
        ...payload,
      }) + '\n',
      'utf8',
    )
  } catch {
    // Best effort
  }
}
