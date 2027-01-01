import React from 'react'
import { setChromeFlagOverride } from '../../bootstrap/state.js'
import type { Command, LocalJsxCommandCall } from '../../types/command.js'
import { BrowserIntegrationMenu } from './chrome_menu.js'

const callChromeCommand: LocalJsxCommandCall = async (
  onDone,
  _context,
  args,
) => {
  const sub = args.trim().toLowerCase()
  if (sub === 'on' || sub === 'enable') {
    setChromeFlagOverride(true)
    onDone('Copilot browser integration enabled.')
    return null
  }
  if (sub === 'off' || sub === 'disable') {
    setChromeFlagOverride(false)
    onDone('Copilot browser integration disabled.')
    return null
  }
  return React.createElement(BrowserIntegrationMenu, {
    onDone: msg => onDone(msg, msg ? undefined : { display: 'skip' }),
  })
}

export const chromeCommand: Command = {
  type: 'local-jsx',
  name: 'chrome',
  description: 'Enable, disable, or inspect browser extension integration',
  argumentHint: '[enable | disable]',
  load: async () => ({ call: callChromeCommand }),
}
