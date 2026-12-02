import { getClaudeAiBaseUrl } from '../../constants/product.js'
import { fetchReferralEligibility } from '../../services/api/referral.js'
import type { Command, LocalCommandResult } from '../../types/command.js'

async function callPassesCommand(): Promise<LocalCommandResult> {
  const eligibility = await fetchReferralEligibility()
  if (!eligibility.eligible) {
    return {
      type: 'text',
      value: 'Guest passes are not currently available for this account.',
    }
  }
  const remaining = eligibility.remainingPasses ?? 0
  return {
    type: 'text',
    value: `You have ${remaining} guest pass(es) remaining. Share at: ${getClaudeAiBaseUrl()}/passes`,
  }
}

export const passesCommand: Command = {
  type: 'local',
  name: 'passes',
  description: 'Check guest pass referral eligibility and remaining passes',
  supportsNonInteractive: true,
  load: async () => ({ call: callPassesCommand }),
}
