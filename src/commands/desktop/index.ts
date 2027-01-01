import React from 'react'
import { getOriginalCwd, getSessionId } from '../../bootstrap/state.js'
import { DesktopHandoff } from '../../components/desktop_handoff.js'
import type { Command, LocalJsxCommandCall } from '../../types/command.js'

export function buildDesktopHandoffDeepLink(
  sessionId: string,
  cwd: string,
): string {
  const params = new URLSearchParams({
    session: sessionId,
    cwd,
  })
  return `copilot://resume?${params.toString()}`
}

const callDesktopCommand: LocalJsxCommandCall = async onDone => {
  const sessionId = getSessionId() || 'current'
  const cwd = getOriginalCwd()
  const deepLink = buildDesktopHandoffDeepLink(sessionId, cwd)
  return React.createElement(DesktopHandoff, {
    deepLinkUrl: deepLink,
    sessionId,
    cwd,
    onConfirm: () => onDone(`Open in Copilot Desktop: ${deepLink}`),
    onCancel: () => onDone(undefined, { display: 'skip' }),
  })
}

export const desktopCommand: Command = {
  type: 'local-jsx',
  name: 'desktop',
  aliases: ['app'],
  description: 'Hand off the current CLI session to the Copilot Desktop app',
  load: async () => ({ call: callDesktopCommand }),
}
