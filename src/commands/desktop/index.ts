import { getOriginalCwd, getSessionId } from '../../bootstrap/state.js'
import type { Command, LocalCommandResult } from '../../types/command.js'

export function buildDesktopHandoffDeepLink(
  sessionId: string,
  cwd: string,
): string {
  const params = new URLSearchParams({
    session: sessionId,
    cwd,
  })
  return `claude://resume?${params.toString()}`
}

async function callDesktopCommand(): Promise<LocalCommandResult> {
  const sessionId = getSessionId() || 'current'
  const cwd = getOriginalCwd()
  const deepLink = buildDesktopHandoffDeepLink(sessionId, cwd)
  return {
    type: 'text',
    value: `Open in Claude Desktop: ${deepLink}`,
  }
}

export const desktopCommand: Command = {
  type: 'local',
  name: 'desktop',
  aliases: ['app'],
  description: 'Hand off the current CLI session to the Desktop app',
  supportsNonInteractive: false,
  load: async () => ({ call: callDesktopCommand }),
}
