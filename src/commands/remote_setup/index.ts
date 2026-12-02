import type { Command, LocalCommandResult } from '../../types/command.js'
import { checkRemotePreconditions } from '../../utilities/background/remote/preconditions.js'

async function callRemoteSetupCommand(): Promise<LocalCommandResult> {
  const result = await checkRemotePreconditions({
    requireGitRepo: false,
  })
  if (result.eligible) {
    const repoSlug = result.repository ?? 'local workspace'
    return {
      type: 'text',
      value: `Remote session setup verified for ${repoSlug}.`,
    }
  }
  const issueLines = result.issues.map(issue => `  • ${issue}`).join('\n')
  return {
    type: 'text',
    value: `Remote session setup issues detected:\n${issueLines}`,
  }
}

export const remoteSetupCommand: Command = {
  type: 'local',
  name: 'remote-setup',
  description: 'Check repository, OAuth, and environment preconditions for cloud sessions',
  supportsNonInteractive: true,
  load: async () => ({ call: callRemoteSetupCommand }),
}
