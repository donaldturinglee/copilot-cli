import React from 'react'
import { Box } from '../../ink/components/box.js'
import { useInput } from '../../ink/hooks/use_input.js'
import type { Tools } from '../../tool.js'
import { resolveAgentModelDisplay } from '../../tools/agent_tool/agent_display.js'
import { resolveAgentTools } from '../../tools/agent_tool/agent_tool_utils.js'
import type { AgentDefinition } from '../../tools/agent_tool/load_agents_dir.js'
import { ThemedText } from '../design_system/themed_text.js'
import { getActualRelativeAgentFilePath } from './agent_file_utils.js'
import { AgentNavigationFooter } from './agent_navigation_footer.js'

export interface AgentDetailProps {
  agent: AgentDefinition
  tools: Tools
  onBack: () => void
}

/**
 * Read-only detail inspector for a built-in or custom subagent definition.
 */
export function AgentDetail({
  agent,
  tools,
  onBack,
}: AgentDetailProps): React.ReactNode {
  useInput((_input, key) => {
    if (key.escape || key.return) {
      onBack()
    }
  })

  const resolvedTools = resolveAgentTools(agent, tools, false)
  const modelLabel = resolveAgentModelDisplay(agent) ?? 'inherit'
  const promptPreview = agent.getSystemPrompt().slice(0, 600)

  return (
    <Box flexDirection="column" gap={1}>
      <ThemedText bold>{agent.agentType}</ThemedText>
      <ThemedText dimColor>
        Location: {getActualRelativeAgentFilePath(agent)} · Model: {modelLabel}
        {agent.memory ? ` · Memory: ${agent.memory}` : ''}
      </ThemedText>
      <Box flexDirection="column">
        <ThemedText bold>Description:</ThemedText>
        <ThemedText>{agent.whenToUse}</ThemedText>
      </Box>
      <Box flexDirection="column">
        <ThemedText bold>
          Tools ({resolvedTools.resolvedTools.length}):
        </ThemedText>
        <ThemedText dimColor>
          {resolvedTools.hasWildcard
            ? 'All tools'
            : resolvedTools.resolvedTools.map(t => t.name).join(', ') || 'None'}
        </ThemedText>
      </Box>
      <Box flexDirection="column">
        <ThemedText bold>System prompt:</ThemedText>
        <ThemedText dimColor>{promptPreview}</ThemedText>
      </Box>
      <AgentNavigationFooter instructions="Enter / Esc back" />
    </Box>
  )
}
