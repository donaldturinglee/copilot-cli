import { getInitialSettings, updateSettingsForSource } from '../settings/settings.js'
import { fetchEnvironments } from './environments.js'
import type { EnvironmentResource } from './types.js'

export function getConfiguredRemoteEnvironmentId(): string | undefined {
  const envOverride =
    process.env.COPILOT_CLI_REMOTE_ENVIRONMENT_ID ||
    process.env.CLAUDE_CODE_REMOTE_ENVIRONMENT_ID
  if (envOverride) {
    return envOverride
  }
  const settings = getInitialSettings() as Record<string, unknown>
  const configured = settings['remoteDialogEnvironmentId'] ?? settings['defaultRemoteEnvironmentId']
  return typeof configured === 'string' && configured.length > 0
    ? configured
    : undefined
}

export function saveSelectedRemoteEnvironmentId(environmentId: string): void {
  updateSettingsForSource('userSettings', {
    defaultRemoteEnvironmentId: environmentId,
  } as Record<string, unknown>)
}

export async function selectRemoteEnvironment(options?: {
  preferredEnvironmentId?: string
  baseUrl?: string
}): Promise<EnvironmentResource> {
  const environments = await fetchEnvironments({ baseUrl: options?.baseUrl })
  if (environments.length === 0) {
    throw new Error(
      'No cloud environments configured for this organization. Run /remote-env or visit claude.ai/code to configure one.',
    )
  }

  const preferred =
    options?.preferredEnvironmentId ?? getConfiguredRemoteEnvironmentId()
  if (preferred) {
    const match = environments.find(env => env.environment_id === preferred)
    if (match) return match
  }

  const active = environments.find(
    env => !env.state || env.state === 'active' || env.state === 'ready',
  )
  return active ?? environments[0]!
}
