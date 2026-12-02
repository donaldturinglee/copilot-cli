import React from 'react'
import { Box } from '../ink/components/box.js'
import { TeleportError } from './teleport_error.js'
import {
  TeleportProgress,
  type TeleportProgressStep,
} from './teleport_progress.js'

export type TeleportResumeWrapperProps = {
  step: TeleportProgressStep
  sessionId: string
  branchName?: string
  error?: string | null
  children?: React.ReactNode
}

export function TeleportResumeWrapper({
  step,
  sessionId,
  branchName,
  error,
  children,
}: TeleportResumeWrapperProps): React.ReactNode {
  if (error) {
    return <TeleportError message={error} sessionId={sessionId} />
  }
  if (step !== 'completed') {
    return (
      <TeleportProgress
        step={step}
        sessionId={sessionId}
        branchName={branchName}
      />
    )
  }
  return <Box flexDirection="column">{children}</Box>
}
