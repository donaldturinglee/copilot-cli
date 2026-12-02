import React from 'react'
import { Text } from '../ink/components/text.js'
import { useVoiceEnabled } from './use_voice_enabled.js'

export type VoiceIndicatorProps = {
  isRecording: boolean
  transcript: string
}

export function VoiceIntegrationStatus({
  isRecording,
  transcript,
}: VoiceIndicatorProps): React.ReactNode {
  const enabled = useVoiceEnabled()
  if (!enabled && !isRecording) return null
  if (!isRecording) return null
  return (
    <Text color="red">
      ● Recording{transcript ? `: ${transcript}` : '…'}
    </Text>
  )
}
