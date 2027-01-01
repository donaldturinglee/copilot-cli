import type { Command, LocalCommandResult } from '../../types/command.js'

async function callPassesCommand(): Promise<LocalCommandResult> {
  return {
    type: 'text',
    value: 'Referral guest passes are not applicable in Copilot CLI.',
  }
}

export const passesCommand: Command = {
  type: 'local',
  name: 'passes',
  description: 'Referral pass status (legacy compatibility)',
  isHidden: true,
  supportsNonInteractive: true,
  load: async () => ({ call: callPassesCommand }),
}
