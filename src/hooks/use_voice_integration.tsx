import React, { useCallback, useEffect, useRef, useState } from 'react'
import { ThemedText } from '../components/design_system/themed_text.js'
import { Box } from '../ink/components/box.js'
import { VoiceRecordingController } from '../services/voice.js'
import { isVoiceModeEnabled } from '../voice/voice_mode_enabled.js'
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
    <ThemedText color="error">
      ● Recording{transcript ? `: ${transcript}` : '…'}
    </ThemedText>
  )
}

export type UseVoiceIntegrationOptions = {
  enabled?: boolean
  onTranscriptCommit?: (text: string) => void
  wsUrlOverride?: string
  accessTokenOverride?: string
}

export type UseVoiceIntegrationResult = {
  startDictation: () => Promise<boolean>
  stopDictation: () => Promise<string>
  cancelDictation: () => Promise<void>
  isRecording: boolean
  rmsLevel: number
  liveTranscript: string
  error: string | null
}

export function useVoiceIntegration(
  opts?: UseVoiceIntegrationOptions,
): UseVoiceIntegrationResult {
  const [isRecording, setIsRecording] = useState(false)
  const [rmsLevel, setRmsLevel] = useState(0)
  const [liveTranscript, setLiveTranscript] = useState('')
  const [error, setError] = useState<string | null>(null)
  const controllerRef = useRef<VoiceRecordingController | null>(null)
  const optsRef = useRef(opts)
  optsRef.current = opts

  useEffect(() => {
    return () => {
      const ctrl = controllerRef.current
      controllerRef.current = null
      if (ctrl) {
        void ctrl.cancel()
      }
    }
  }, [])

  const startDictation = useCallback(async (): Promise<boolean> => {
    const currentOpts = optsRef.current
    if (currentOpts?.enabled === false) {
      return false
    }
    const isAllowed =
      currentOpts?.enabled === true ||
      isVoiceModeEnabled() ||
      Boolean(currentOpts?.wsUrlOverride)
    if (!isAllowed) {
      return false
    }

    if (controllerRef.current?.isRecording) {
      return true
    }

    setLiveTranscript('')
    setRmsLevel(0)
    setError(null)

    const controller = new VoiceRecordingController({
      wsUrlOverride: currentOpts?.wsUrlOverride,
      accessTokenOverride: currentOpts?.accessTokenOverride,
      onRmsLevel: current => {
        setRmsLevel(current)
      },
      onTranscriptUpdate: text => {
        setLiveTranscript(text)
      },
      onError: errMsg => {
        setError(errMsg)
      },
    })

    const started = await controller.start()
    if (!started) {
      setIsRecording(false)
      return false
    }

    controllerRef.current = controller
    setIsRecording(true)
    return true
  }, [])

  const stopDictation = useCallback(async (): Promise<string> => {
    const controller = controllerRef.current
    controllerRef.current = null
    if (!controller) {
      setIsRecording(false)
      setRmsLevel(0)
      return ''
    }

    const snapshot = await controller.stop()
    setIsRecording(false)
    setRmsLevel(0)
    setLiveTranscript(snapshot.transcript)
    if (snapshot.transcript.trim().length > 0) {
      optsRef.current?.onTranscriptCommit?.(snapshot.transcript)
    }
    return snapshot.transcript
  }, [])

  const cancelDictation = useCallback(async (): Promise<void> => {
    const controller = controllerRef.current
    controllerRef.current = null
    if (controller) {
      await controller.cancel()
    }
    setIsRecording(false)
    setRmsLevel(0)
    setLiveTranscript('')
  }, [])

  return {
    startDictation,
    stopDictation,
    cancelDictation,
    isRecording,
    rmsLevel,
    liveTranscript,
    error,
  }
}

export type VoiceStatusIndicatorProps = {
  isRecording: boolean
  rmsLevel?: number
  liveTranscript?: string
  error?: string | null
}

function renderRmsMeter(rmsLevel = 0): string {
  const clamped = Math.max(0, Math.min(1, rmsLevel))
  const glyphs = ['▁', '▂', '▄', '▆', '█']
  const activeBars = Math.round(clamped * glyphs.length)
  return glyphs
    .map((g, idx) => (idx < activeBars ? g : '·'))
    .join('')
}

export function VoiceStatusIndicator({
  isRecording,
  rmsLevel = 0,
  liveTranscript = '',
  error = null,
}: VoiceStatusIndicatorProps): React.ReactNode {
  if (error) {
    return (
      <Box flexDirection="row" gap={1}>
        <ThemedText color="error" bold>
          ✗ Voice:
        </ThemedText>
        <ThemedText color="error">{error}</ThemedText>
      </Box>
    )
  }

  if (!isRecording) {
    return null
  }

  return (
    <Box flexDirection="row" gap={1}>
      <ThemedText color="error" bold>
        ● REC
      </ThemedText>
      <ThemedText color="warning">[{renderRmsMeter(rmsLevel)}]</ThemedText>
      {liveTranscript ? (
        <ThemedText>{liveTranscript}</ThemedText>
      ) : (
        <ThemedText dimColor>Listening…</ThemedText>
      )}
    </Box>
  )
}
