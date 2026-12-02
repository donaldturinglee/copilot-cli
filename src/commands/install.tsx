import type { Command, LocalCommandResult } from '../types/command.js'
import { installLatest } from '../utilities/native_installer/index.js'

async function callInstallCommand(args: string): Promise<LocalCommandResult> {
  const target = args.trim() || undefined
  const res = await installLatest({ target })
  return {
    type: 'text',
    value: res.messages.map(m => m.message).join('\n'),
  }
}

export const installCommand: Command = {
  type: 'local',
  name: 'install',
  description: 'Install or repair the native self-updating CLI binary',
  argumentHint: '[version]',
  supportsNonInteractive: true,
  load: async () => ({ call: callInstallCommand }),
}
