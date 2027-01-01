import { getClaudeAiBaseUrl } from '../../constants/product.js'
import type { Command, LocalCommandResult } from '../../types/command.js'

async function callInstallSlackApp(): Promise<LocalCommandResult> {
  const url = `${getClaudeAiBaseUrl()}/slack/install`
  return {
    type: 'text',
    value: `Install the Copilot Slack integration: ${url}`,
  }
}

export const installSlackAppCommand: Command = {
  type: 'local',
  name: 'install-slack-app',
  description: 'Open setup instructions to install the Copilot Slack app',
  supportsNonInteractive: true,
  load: async () => ({ call: callInstallSlackApp }),
}
