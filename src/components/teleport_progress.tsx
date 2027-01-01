import React from 'react'
import { Box } from '../ink/components/box.js'
import { ThemedText } from './design_system/themed_text.js'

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
      <ThemedText color={step === 'completed' ? 'success' : 'suggestion'}>
        {step === 'completed' ? '✓' : '◐'} {STEP_LABELS[step]}
      </ThemedText>
      {sessionId ? (
        <ThemedText dimColor>  Session: {sessionId}</ThemedText>
      ) : null}
      {branchName ? (
        <ThemedText dimColor>  Branch: {branchName}</ThemedText>
      ) : null}
    </Box>
  )
}
