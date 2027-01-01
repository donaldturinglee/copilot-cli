import type { Command, LocalCommandResult } from '../../types/command.js'
import { isVoiceModeEnabled } from '../../voice/voice_mode_enabled.js'

async function callVoiceCommand(): Promise<LocalCommandResult> {
  if (!isVoiceModeEnabled()) {
    return {
      type: 'text',
      value:
        'Voice mode is currently disabled. Set COPILOT_STT_ENDPOINT (e.g. local Whisper HTTP STT) and enable VOICE_MODE to use Push-to-Talk.',
    }
  }
  return {
    type: 'text',
    value: 'Voice Push-to-Talk is ready. Hold Space/Modifier on an empty prompt to dictate.',
  }
}

export const voiceCommand: Command = {
  type: 'local',
  name: 'voice',
  description: 'Inspect or toggle Push-to-Talk streaming voice dictation',
  supportsNonInteractive: false,
  isEnabled: () => isVoiceModeEnabled(),
  load: async () => ({ call: callVoiceCommand }),
}
