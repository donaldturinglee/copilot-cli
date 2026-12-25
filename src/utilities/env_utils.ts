import memoize from 'lodash-es/memoize.js'
import { homedir } from 'os'
import { join } from 'path'

export const getCopilotConfigHomeDir = memoize(
  (): string => {
    return (
      process.env.COPILOT_CONFIG_DIR ?? join(homedir(), '.copilot')
    ).normalize('NFC')
  },
  () => process.env.COPILOT_CONFIG_DIR,
)

export const getClaudeConfigHomeDir = getCopilotConfigHomeDir

export function getTeamsDir(): string {
  return join(getCopilotConfigHomeDir(), 'teams')
}

export function hasNodeOption(flag: string): boolean {
  const nodeOptions = process.env.NODE_OPTIONS
  if (!nodeOptions) {
    return false
  }
  return nodeOptions.split(/\s+/).includes(flag)
}

export function isEnvTruthy(envVar: string | boolean | undefined): boolean {
  if (!envVar) return false
  if (typeof envVar === 'boolean') return envVar
  const normalizedValue = envVar.toLowerCase().trim()
  return ['1', 'true', 'yes', 'on'].includes(normalizedValue)
}

export function isEnvDefinedFalsy(
  envVar: string | boolean | undefined,
): boolean {
  if (envVar === undefined) return false
  if (typeof envVar === 'boolean') return !envVar
  if (!envVar) return false
  const normalizedValue = envVar.toLowerCase().trim()
  return ['0', 'false', 'no', 'off'].includes(normalizedValue)
}

export const isEnvFalsy = isEnvDefinedFalsy

export function isBareMode(): boolean {
  return (
    isEnvTruthy(process.env.COPILOT_CLI_SIMPLE) ||
    process.argv.includes('--bare')
  )
}

export function parseEnvVars(
  rawEnvArgs: string[] | undefined,
): Record<string, string> {
  const parsedEnv: Record<string, string> = {}

  if (rawEnvArgs) {
    for (const envStr of rawEnvArgs) {
      const [key, ...valueParts] = envStr.split('=')
      if (!key || valueParts.length === 0) {
        throw new Error(
          `Invalid environment variable format: ${envStr}, environment variables should be added as: -e KEY1=value1 -e KEY2=value2`,
        )
      }
      parsedEnv[key] = valueParts.join('=')
    }
  }
  return parsedEnv
}

export function getAwsRegion(): string {
  return process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || 'us-east-1'
}

export function getDefaultVertexRegion(): string {
  return process.env.CLOUD_ML_REGION || 'us-east5'
}

export function shouldMaintainProjectWorkingDir(): boolean {
  return isEnvTruthy(process.env.COPILOT_BASH_MAINTAIN_PROJECT_WORKING_DIR)
}

export function isRunningOnHomespace(): boolean {
  return false
}

export function isInProtectedNamespace(): boolean {
  return false
}

export function getVertexRegionForModel(
  _model: string | undefined,
): string | undefined {
  return getDefaultVertexRegion()
}
