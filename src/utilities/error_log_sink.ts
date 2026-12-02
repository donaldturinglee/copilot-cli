import { appendFileSync, mkdirSync } from 'fs'
import { dirname, join } from 'path'
import { getSessionId } from '../bootstrap/state.js'
import { getClaudeConfigHomeDir } from './env_utils.js'
import { attachErrorLogSink } from './log.js'

export function getSessionErrorLogPath(): string {
  return join(
    getClaudeConfigHomeDir(),
    'logs',
    `errors-${getSessionId() || 'session'}.jsonl`,
  )
}

export function getMcpServerLogPath(serverName: string): string {
  const safe = serverName.replace(/[^a-zA-Z0-9_-]/g, '_')
  return join(getClaudeConfigHomeDir(), 'logs', `mcp-${safe}.jsonl`)
}

function appendJsonLine(filePath: string, payload: Record<string, unknown>): void {
  try {
    mkdirSync(dirname(filePath), { recursive: true })
    appendFileSync(filePath, JSON.stringify(payload) + '\n', 'utf8')
  } catch {
    // Best-effort disk error sink
  }
}

export function initializeErrorLogSink(): void {
  attachErrorLogSink({
    logError: error => {
      appendJsonLine(getSessionErrorLogPath(), {
        ts: new Date().toISOString(),
        type: 'error',
        name: error.name,
        message: error.message,
        stack: error.stack,
      })
    },
    logMcpError: (serverName, error) => {
      appendJsonLine(getMcpServerLogPath(serverName), {
        ts: new Date().toISOString(),
        type: 'mcp_error',
        serverName,
        error: error instanceof Error ? error.message : String(error),
      })
    },
    logMcpDebug: (serverName, message) => {
      appendJsonLine(getMcpServerLogPath(serverName), {
        ts: new Date().toISOString(),
        type: 'mcp_debug',
        serverName,
        message,
      })
    },
    getErrorsPath: getSessionErrorLogPath,
    getMcpLogsPath: getMcpServerLogPath,
  })
}
