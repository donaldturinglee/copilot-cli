import type { AgentDefinition } from '../../tools/agent_tool/load_agents_dir.js'
import type { SettingSource } from '../../utilities/settings/constants.js'

export const AGENT_PATHS = {
  FOLDER_NAME: '.copilot',
  AGENTS_DIR: 'agents',
} as const

type WithPreviousMode = { previousMode: ModeState }
type WithAgent = { agent: AgentDefinition }

export type ModeState =
  | { mode: 'main-menu' }
  | { mode: 'list-agents'; source: SettingSource | 'all' | 'built-in' }
  | ({ mode: 'agent-menu' } & WithAgent & WithPreviousMode)
  | ({ mode: 'view-agent' } & WithAgent & WithPreviousMode)
  | { mode: 'create-agent' }
  | ({ mode: 'edit-agent' } & WithAgent & WithPreviousMode)
  | ({ mode: 'delete-confirm' } & WithAgent & WithPreviousMode)

export interface AgentValidationResult {
  isValid: boolean
  warnings: string[]
  errors: string[]
}
