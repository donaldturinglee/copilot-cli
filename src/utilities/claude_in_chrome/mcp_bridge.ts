import { getChromeFlagOverride } from '../../bootstrap/state.js'
import { isEnvTruthy } from '../env_utils.js'
import { CLAUDE_IN_CHROME_MCP_SERVER_NAME } from './common.js'

export function isClaudeInChromeEnabled(): boolean {
  const flagOverride = getChromeFlagOverride()
  if (typeof flagOverride === 'boolean') {
    return flagOverride
  }
  return isEnvTruthy(process.env.COPILOT_CLI_BROWSER_BRIDGE)
}

export function buildClaudeInChromeMcpConfig(execPath: string = process.execPath): {
  name: string
  command: string
  args: string[]
} {
  return {
    name: CLAUDE_IN_CHROME_MCP_SERVER_NAME,
    command: execPath,
    args: ['--claude-in-chrome-mcp'],
  }
}
