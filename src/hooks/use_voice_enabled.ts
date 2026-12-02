import { useMemo } from 'react'
import { isVoiceModeEnabled } from '../voice/voice_mode_enabled.js'

export function useVoiceEnabled(): boolean {
  return useMemo(() => isVoiceModeEnabled(), [])
}
