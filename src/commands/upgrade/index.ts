import type { Command, LocalCommandResult } from '../../types/command.js'

async function callUpgradeCommand(): Promise<LocalCommandResult> {
  return {
    type: 'text',
    value:
      'Copilot CLI uses direct provider API keys and local model endpoints — run /provider to switch providers or /usage to view session usage.',
  }
}

export const upgradeCommand: Command = {
  type: 'local',
  name: 'upgrade',
  description: 'View provider billing and plan configuration help',
  isHidden: true,
  supportsNonInteractive: true,
  load: async () => ({ call: callUpgradeCommand }),
}
