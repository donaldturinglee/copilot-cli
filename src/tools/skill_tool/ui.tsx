/**
 * Ink TUI renderers for `SkillTool`.
 */

import React from 'react'
import { ThemedText } from '../../components/design_system/themed_text.js'
import { MessageResponse } from '../../components/message_response.js'
import { Box } from '../../ink/components/box.js'
import type { ProgressMessage } from '../../types/message.js'
import type { SkillToolProgress } from '../../types/tools.js'
import type { SkillToolInput, SkillToolOutput } from './skill_tool.js'

/**
 * Renders the skill name and optional arguments in the transcript.
 */
export function renderSkillToolUseMessage(
  input: Partial<SkillToolInput>,
): React.ReactNode {
  if (!input.skill) {
    return null
  }
  const cleanName = input.skill.startsWith('/')
    ? input.skill
    : `/${input.skill}`
  return <ThemedText>{cleanName}</ThemedText>
}

/**
 * Renders live progress for forked skill subagents.
 */
export function renderSkillToolProgressMessage(
  progressMessages: ProgressMessage<SkillToolProgress>[],
): React.ReactNode {
  if (progressMessages.length === 0) {
    return null
  }
  const recent = progressMessages.slice(-3)
  const lines = recent
    .map(pm => {
      const d = pm.data as unknown as Record<string, unknown>
      if (typeof d?.progressMessage === 'string') return d.progressMessage
      if (typeof d?.toolName === 'string') return d.toolName
      return null
    })
    .filter((s): s is string => Boolean(s))
  return (
    <MessageResponse>
      {lines.length > 0 ? (
        <Box flexDirection="column">
          {lines.map((line, i) => (
            <ThemedText key={i} dimColor>
              {line}
            </ThemedText>
          ))}
        </Box>
      ) : (
        <ThemedText dimColor>
          Running forked skill ({progressMessages.length}{' '}
          {progressMessages.length === 1 ? 'step' : 'steps'})…
        </ThemedText>
      )}
    </MessageResponse>
  )
}

/**
 * Renders completion status for inline and forked skill executions.
 */
export function renderSkillToolResultMessage(
  output: SkillToolOutput,
): React.ReactNode {
  if (output.mode === 'fork') {
    return (
      <MessageResponse>
        <ThemedText>Done</ThemedText>
      </MessageResponse>
    )
  }
  const details: string[] = [
    `Successfully loaded skill ${output.commandName}`,
  ]
  if (output.allowedTools?.length) {
    details.push(
      `${output.allowedTools.length} ${output.allowedTools.length === 1 ? 'tool' : 'tools'} allowed`,
    )
  }
  if (output.model) {
    details.push(`model ${output.model}`)
  }
  return (
    <MessageResponse>
      <Box flexDirection="row">
        <ThemedText>{details.join(' · ')}</ThemedText>
      </Box>
    </MessageResponse>
  )
}
