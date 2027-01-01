import React from 'react'
import type { Command, LocalJsxCommandCall } from '../../types/command.js'
import { MobileQrPane } from './mobile_pane.js'

const callMobileCommand: LocalJsxCommandCall = async onDone =>
  React.createElement(MobileQrPane, {
    onClose: () => onDone(undefined, { display: 'skip' }),
  })

export const mobileCommand: Command = {
  type: 'local-jsx',
  name: 'mobile',
  aliases: ['ios', 'android'],
  description: 'Display a QR code and link to connect from the mobile app',
  load: async () => ({ call: callMobileCommand }),
}
