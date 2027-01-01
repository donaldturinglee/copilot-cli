import React from 'react'
import type { Command, LocalJsxCommandCall } from '../../types/command.js'
import { SessionInfoPane } from './session_pane.js'

const callSessionCommand: LocalJsxCommandCall = async onDone =>
  React.createElement(SessionInfoPane, {
    onClose: () => onDone(undefined, { display: 'skip' }),
  })

export const sessionCommand: Command = {
  type: 'local-jsx',
  name: 'session',
  description: 'Show current local and remote session identifiers and QR code',
  load: async () => ({ call: callSessionCommand }),
}
