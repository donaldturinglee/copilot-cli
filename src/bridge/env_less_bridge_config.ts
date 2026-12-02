import { isEnvTruthy } from '../utilities/env_utils.js'

export type EnvLessBridgeConfig = {
  enabled: boolean
  useHybridTransport: boolean
  outboundOnlyDefault: boolean
}

/**
 * Resolves v2 environment-less Direct Bridge configuration (used by REPL Bridge
 * `/v1/code/sessions` without requiring an `/environments/bridge` registration).
 */
export function getEnvLessBridgeConfig(): EnvLessBridgeConfig {
  const forceV1 = isEnvTruthy(process.env.COPILOT_CLI_FORCE_V1_BRIDGE)
  if (forceV1) {
    return {
      enabled: false,
      useHybridTransport: false,
      outboundOnlyDefault: false,
    }
  }

  const enabled =
    isEnvTruthy(process.env.COPILOT_CLI_ENVLESS_BRIDGE) ||
    !isEnvTruthy(process.env.COPILOT_CLI_DISABLE_ENVLESS_BRIDGE)

  return {
    enabled,
    useHybridTransport: true,
    outboundOnlyDefault: isEnvTruthy(process.env.COPILOT_CLI_BRIDGE_OUTBOUND_ONLY),
  }
}
