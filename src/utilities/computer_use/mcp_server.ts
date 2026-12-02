import { isFeatureEnabled } from '../feature_flags.js'

export const COMPUTER_USE_MCP_NAME = 'computer-use'

export function isComputerUseEnabled(): boolean {
  return (
    isFeatureEnabled('CHICAGO_MCP') ||
    process.env.COPILOT_CLI_ENABLE_COMPUTER_USE === '1'
  )
}
