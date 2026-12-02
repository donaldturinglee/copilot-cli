import React from 'react'
import { Box } from '../ink/components/box.js'
import { Text } from '../ink/components/text.js'

export type TeleportProgressStep =
  | 'validating'
  | 'bundling'
  | 'uploading'
  | 'fetching_events'
  | 'checking_out_branch'
  | 'completed'

export type TeleportProgressProps = {
  step: TeleportProgressStep
  sessionId?: string
  branchName?: string
}

const STEP_LABELS: Record<TeleportProgressStep, string> = {
  validating: 'Validating repository and preconditions…',
  bundling: 'Packing repository state into Git bundle…',
  uploading: 'Creating remote session…',
  fetching_events: 'Hydrating remote session transcript…',
  checking_out_branch: 'Checking out teleported Git branch…',
  completed: 'Teleport complete.',
}

export function TeleportProgress({
  step,
  sessionId,
  branchName,
}: TeleportProgressProps): React.ReactNode {
  return (
    <Box flexDirection="column">
      <Text color={step === 'completed' ? 'green' : 'cyan'}>
        {step === 'completed' ? '✓' : '◐'} {STEP_LABELS[step]}
      </Text>
      {sessionId ? <Text dimColor>  Session: {sessionId}</Text> : null}
      {branchName ? <Text dimColor>  Branch: {branchName}</Text> : null}
    </Box>
  )
}
