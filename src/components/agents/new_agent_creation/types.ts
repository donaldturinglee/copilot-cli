import type { AgentColorName } from '../../../tools/agent_tool/agent_color_manager.js'
import type { AgentMemoryScope } from '../../../tools/agent_tool/agent_memory.js'
import type { CustomAgentDefinition } from '../../../tools/agent_tool/load_agents_dir.js'
import type { SettingSource } from '../../../utilities/settings/constants.js'
import type { GeneratedAgent } from '../generate_agent.js'

export interface AgentWizardData extends Record<string, unknown> {
  location: SettingSource | null
  method: 'generate' | 'manual' | null
  wasGenerated?: boolean
  generationPrompt: string
  isGenerating: boolean
  generatedAgent?: GeneratedAgent
  agentType: string
  systemPrompt: string
  whenToUse: string
  selectedTools: string[] | undefined
  selectedModel: string | undefined
  selectedColor?: AgentColorName
  selectedMemory?: AgentMemoryScope
  finalAgent?: CustomAgentDefinition
}
