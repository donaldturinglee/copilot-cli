import { isEnvTruthy } from '../../utilities/env_utils.js'
import { isEssentialTrafficOnly } from '../../utilities/privacy_level.js'

export type AnalyticsSinkName = 'firstParty' | 'datadog' | 'otel'

const killedSinks = new Set<AnalyticsSinkName>()

export function isSinkKilled(name: AnalyticsSinkName): boolean {
  if (killedSinks.has(name)) return true
  if (isEssentialTrafficOnly()) return true
  if (isEnvTruthy(process.env.DISABLE_TELEMETRY)) return true
  if (name === 'datadog' && isEnvTruthy(process.env.COPILOT_CLI_DISABLE_DATADOG)) {
    return true
  }
  if (name === 'firstParty' && isEnvTruthy(process.env.COPILOT_CLI_DISABLE_1P_EVENTS)) {
    return true
  }
  return false
}

export function setSinkKilledForTesting(
  name: AnalyticsSinkName,
  killed: boolean,
): void {
  if (killed) killedSinks.add(name)
  else killedSinks.delete(name)
}

export function resetKilledSinksForTesting(): void {
  killedSinks.clear()
}
