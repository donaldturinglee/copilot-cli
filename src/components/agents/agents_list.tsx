import React from 'react'
import { Box } from '../../ink/components/box.js'
import {
  compareAgentsByName,
  getOverrideSourceLabel,
  type ResolvedAgent,
  resolveAgentModelDisplay,
} from '../../tools/agent_tool/agent_display.js'
import type { AgentDefinition } from '../../tools/agent_tool/load_agents_dir.js'
import type { SettingSource } from '../../utilities/settings/constants.js'
import { Select } from '../custom_select/select.js'
import { ThemedText } from '../design_system/themed_text.js'
import { AgentNavigationFooter } from './agent_navigation_footer.js'
import { getAgentSourceDisplayName } from './utils.js'

export interface AgentsListProps {
  source: SettingSource | 'all' | 'built-in'
  agents: readonly ResolvedAgent[]
  onSelectAgent: (agent: AgentDefinition) => void
  onCreateNew: () => void
  onBack: () => void
}

/**
 * Filterable list of configured subagents with shadowing indicators.
 */
export function AgentsList({
  source,
  agents,
  onSelectAgent,
  onCreateNew,
  onBack,
}: AgentsListProps): React.ReactNode {
  const filtered = agents
    .filter(a => (source === 'all' ? true : a.source === source))
    .sort(compareAgentsByName)

  const options = [
    {
      label: '+ Create new agent…',
      value: '__create__',
      description: 'Create a project or user subagent (.copilot/agents/)',
    },
    ...filtered.map(agent => {
      const model = resolveAgentModelDisplay(agent)
      const shadowPrefix = agent.overriddenBy
        ? `(shadowed by ${getOverrideSourceLabel(agent.overriddenBy)}) `
        : ''
      return {
        label: `${shadowPrefix}${agent.agentType}${model ? ` · ${model}` : ''}`,
        value: `${agent.source}:${agent.agentType}`,
        description: agent.whenToUse.slice(0, 80),
      }
    }),
  ]

  return (
    <Box flexDirection="column" gap={1}>
      <ThemedText bold>
        {getAgentSourceDisplayName(source)} ({filtered.length})
      </ThemedText>
      <Select
        options={options}
        onChange={val => {
          if (val === '__create__') {
            onCreateNew()
            return
          }
          const found = filtered.find(
            a => `${a.source}:${a.agentType}` === val,
          )
          if (found) {
            onSelectAgent(found)
          }
        }}
        onCancel={onBack}
      />
      <AgentNavigationFooter />
    </Box>
  )
}
