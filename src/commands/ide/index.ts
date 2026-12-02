import type { Command, LocalCommandResult } from '../../types/command.js'
import { getCwd } from '../../utilities/cwd.js'
import { discoverIdeLockfiles } from '../../utilities/ide.js'

async function callIdeCommand(): Promise<LocalCommandResult> {
  const detected = discoverIdeLockfiles(undefined, getCwd())
  if (detected.length === 0) {
    return {
      type: 'text',
      value: 'No running IDE bridge instances detected for this workspace.',
    }
  }
  const lines = detected.map(
    d => `  • ${d.name} (port ${d.port}, ${d.workspaceFolders.join(', ') || 'global'})`,
  )
  return {
    type: 'text',
    value: `Detected IDE instances:\n${lines.join('\n')}`,
  }
}

export const ideCommand: Command = {
  type: 'local',
  name: 'ide',
  description: 'List or connect to running VS Code / JetBrains IDE integrations',
  supportsNonInteractive: true,
  load: async () => ({ call: callIdeCommand }),
}
