/**
 * Ink TUI renderers for `CronCreateTool`, `CronDeleteTool`, and `CronListTool`.
 */

import React from 'react'
import { MessageResponse } from '../../components/message_response.js'
import { Box } from '../../ink/components/box.js'
import { Text } from '../../ink/components/text.js'
import { truncate } from '../../utilities/truncate.js'
import type { CronCreateOutput } from './cron_create_tool.js'
import type { CronDeleteOutput } from './cron_delete_tool.js'
import type { CronListOutput } from './cron_list_tool.js'

// --- CronCreate -------------------------------------------------------------

export function renderCreateToolUseMessage(
  input: Partial<{ cron: string; prompt: string }>,
): React.ReactNode {
  const promptPart = input.prompt
    ? `: ${truncate(input.prompt, 60, { preferTruncationOnSpace: true })}`
    : ''
  return `${input.cron ?? ''}${promptPart}`
}

export function renderCreateResultMessage(
  output: CronCreateOutput,
): React.ReactNode {
  return (
    <MessageResponse>
      <Text>
        Scheduled <Text bold>{output.id}</Text>{' '}
        <Text dimColor>({output.humanSchedule})</Text>
      </Text>
    </MessageResponse>
  )
}

// --- CronDelete -------------------------------------------------------------

export function renderDeleteToolUseMessage(
  input: Partial<{ id: string }>,
): React.ReactNode {
  return input.id ?? ''
}

export function renderDeleteResultMessage(
  output: CronDeleteOutput,
): React.ReactNode {
  return (
    <MessageResponse>
      <Text>
        Cancelled <Text bold>{output.id}</Text>
      </Text>
    </MessageResponse>
  )
}

// --- CronList ---------------------------------------------------------------

export function renderListToolUseMessage(): React.ReactNode {
  return ''
}

export function renderListResultMessage(
  output: CronListOutput,
): React.ReactNode {
  if (output.jobs.length === 0) {
    return (
      <MessageResponse>
        <Text dimColor>No scheduled jobs</Text>
      </MessageResponse>
    )
  }
  return (
    <MessageResponse>
      <Box flexDirection="column">
        {output.jobs.map(job => (
          <Text key={job.id}>
            <Text bold>{job.id}</Text>{' '}
            <Text dimColor>{job.humanSchedule}</Text>
            {job.nextFireTime ? (
              <Text dimColor> (next: {job.nextFireTime})</Text>
            ) : null}
          </Text>
        ))}
      </Box>
    </MessageResponse>
  )
}
