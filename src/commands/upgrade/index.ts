import { getClaudeAiBaseUrl } from '../../constants/product.js'
import type { Command, LocalCommandResult } from '../../types/command.js'
import { getSubscriptionType } from '../../utilities/auth.js'

async function callUpgradeCommand(): Promise<LocalCommandResult> {
  const current = getSubscriptionType() ?? 'free'
  const upgradeUrl = `${getClaudeAiBaseUrl()}/upgrade`
  return {
    type: 'text',
    value: `Current plan: ${current}\nUpgrade your subscription at: ${upgradeUrl}`,
  }
}

export const upgradeCommand: Command = {
  type: 'local',
  name: 'upgrade',
  description: 'View subscription tier and open plan upgrade link',
  supportsNonInteractive: true,
  load: async () => ({ call: callUpgradeCommand }),
}
