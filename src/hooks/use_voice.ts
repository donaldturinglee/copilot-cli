import { useCallback, useState } from 'react'
import { isVoiceModeEnabled } from '../voice/voice_mode_enabled.js'

export type UseVoiceState = {
  isRecording: boolean
  liveTranscript: string
  error: string | null
  startPushToTalk: (opts?: {
    wsUrlOverride?: string
    accessTokenOverride?: string
  }) => Promise<boolean>
  stopPushToTalk: () => Promise<string>
}

/**
 * Lazy-loads `voice_stream_stt` ONLY when `VOICE_MODE` is enabled and invoked,
 * guaranteeing zero module load overhead when `VOICE_MODE=false`.
 */
export function useVoice(): UseVoiceState {
  const [isRecording, setIsRecording] = useState(false)
  const [liveTranscript, setLiveTranscript] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [activeConn, setActiveConn] = useState<{
    finalize: () => Promise<unknown>
    close: () => void
  } | null>(null)

  const startPushToTalk = useCallback(
    async (opts?: {
      wsUrlOverride?: string
      accessTokenOverride?: string
    }): Promise<boolean> => {
      if (!isVoiceModeEnabled() && !opts?.wsUrlOverride) {
        return false
      }
      setLiveTranscript('')
      setError(null)
      const { connectVoiceStream } = await import(
        '../services/voice_stream_stt.js'
      )
      const conn = await connectVoiceStream(
        {
          onTranscript: text => {
            if (text) {
              setLiveTranscript(prev => (prev ? `${prev}${text}` : text))
            }
          },
          onError: msg => setError(msg),
          onClose: () => setIsRecording(false),
        },
        opts,
      )
      if (!conn) return false
      setActiveConn(conn)
      setIsRecording(true)
      return true
    },
    [],
  )

  const stopPushToTalk = useCallback(async (): Promise<string> => {
    if (activeConn) {
      await activeConn.finalize()
      activeConn.close()
      setActiveConn(null)
    }
    setIsRecording(false)
    return liveTranscript
  }, [activeConn, liveTranscript])

  return {
    isRecording,
    liveTranscript,
    error,
    startPushToTalk,
    stopPushToTalk,
  }
}
