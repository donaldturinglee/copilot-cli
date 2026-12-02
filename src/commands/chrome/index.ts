import { setChromeFlagOverride } from '../../bootstrap/state.js'
import type { Command, LocalCommandResult } from '../../types/command.js'
import {
  isClaudeInChromeEnabled,
} from '../../utilities/claude_in_chrome/index.js'

async function callChromeCommand(args: string): Promise<LocalCommandResult> {
  const sub = args.trim().toLowerCase()
  if (sub === 'on' || sub === 'enable') {
    setChromeFlagOverride(true)
    return { type: 'text', value: 'Claude in Chrome integration enabled.' }
  }
  if (sub === 'off' || sub === 'disable') {
    setChromeFlagOverride(false)
    return { type: 'text', value: 'Claude in Chrome integration disabled.' }
  }
  const active = isClaudeInChromeEnabled()
  return {
    type: 'text',
    value: `Claude in Chrome is currently ${active ? 'enabled' : 'disabled'}. Usage: /chrome [enable|disable]`,
  }
}

export const chromeCommand: Command = {
  type: 'local',
  name: 'chrome',
  description: 'Enable, disable, or inspect Claude in Chrome browser integration',
  argumentHint: '[enable | disable]',
  supportsNonInteractive: true,
  load: async () => ({ call: callChromeCommand }),
}
