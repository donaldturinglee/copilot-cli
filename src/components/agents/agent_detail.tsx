import React, { useMemo, useState } from 'react'
import { Box } from '../../ink/components/box.js'
import { useInput } from '../../ink/hooks/use_input.js'
import type { Tools } from '../../tool.js'
import { resolveAgentModelDisplay } from '../../tools/agent_tool/agent_display.js'
import { resolveAgentTools } from '../../tools/agent_tool/agent_tool_utils.js'
import type { AgentDefinition } from '../../tools/agent_tool/load_agents_dir.js'
import { Byline } from '../design_system/byline.js'
import { KeyboardShortcutHint } from '../design_system/keyboard_shortcut_hint.js'
import { ThemedText } from '../design_system/themed_text.js'
import { Markdown } from '../markdown.js'
import { getActualRelativeAgentFilePath } from './agent_file_utils.js'

export interface AgentDetailProps {
  agent: AgentDefinition
  tools: Tools
  onBack: () => void
}

const PROMPT_PAGE_LINES = 12

/**
 * Read-only detail inspector for a built-in or custom subagent definition.
 */
export function AgentDetail({
  agent,
  tools,
  onBack,
}: AgentDetailProps): React.ReactNode {
  const fullPrompt = useMemo(() => agent.getSystemPrompt(), [agent])
  const promptLines = useMemo(() => fullPrompt.split('\n'), [fullPrompt])
  const canScroll = promptLines.length > PROMPT_PAGE_LINES
  const maxOffset = Math.max(0, promptLines.length - PROMPT_PAGE_LINES)
  const [scrollOffset, setScrollOffset] = useState(0)

  useInput((input, key, event) => {
    if (key.escape || key.return) {
      onBack()
      event.stopImmediatePropagation()
      return
    }
    if (!canScroll) return
    if (key.upArrow || input === 'k') {
      setScrollOffset(prev => Math.max(0, prev - 1))
      event.stopImmediatePropagation()
    } else if (key.downArrow || input === 'j') {
      setScrollOffset(prev => Math.min(maxOffset, prev + 1))
      event.stopImmediatePropagation()
    } else if (key.pageUp) {
      setScrollOffset(prev => Math.max(0, prev - PROMPT_PAGE_LINES))
      event.stopImmediatePropagation()
    } else if (key.pageDown) {
      setScrollOffset(prev => Math.min(maxOffset, prev + PROMPT_PAGE_LINES))
      event.stopImmediatePropagation()
    }
  })

  const resolvedTools = resolveAgentTools(agent, tools, false)
  const modelLabel = resolveAgentModelDisplay(agent) ?? 'inherit'
  const clampedOffset = Math.min(scrollOffset, maxOffset)
  const visiblePrompt = canScroll
    ? promptLines
        .slice(clampedOffset, clampedOffset + PROMPT_PAGE_LINES)
        .join('\n')
    : fullPrompt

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
        <ThemedText bold>
          System prompt:
          {canScroll
            ? ` (lines ${clampedOffset + 1}–${Math.min(promptLines.length, clampedOffset + PROMPT_PAGE_LINES)} of ${promptLines.length})`
            : ''}
        </ThemedText>
        <Markdown>{visiblePrompt}</Markdown>
      </Box>
      <Byline>
        {canScroll ? (
          <KeyboardShortcutHint shortcut="↑/↓" action="scroll prompt" />
        ) : null}
        <KeyboardShortcutHint shortcut="Enter/Esc" action="go back" />
      </Byline>
    </Box>
  )
}
