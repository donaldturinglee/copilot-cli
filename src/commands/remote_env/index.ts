import type { Command, LocalCommandResult } from '../../types/command.js'
import { errorMessage } from '../../utilities/errors.js'
import { fetchEnvironments } from '../../utilities/teleport/environments.js'
import { selectRemoteEnvironment } from '../../utilities/teleport/environment_selection.js'
import type { EnvironmentResource } from '../../utilities/teleport/types.js'

async function callRemoteEnvCommand(args: string): Promise<LocalCommandResult> {
  const preferred = args.trim() || undefined
  try {
    const envs: EnvironmentResource[] = await fetchEnvironments()
    if (envs.length === 0) {
      return {
        type: 'text',
        value: 'No cloud environments available for this organization.',
      }
    }
    if (preferred) {
      const selected = await selectRemoteEnvironment({
        preferredEnvironmentId: preferred,
      })
      process.env.CLAUDE_CODE_ENVIRONMENT_ID = selected.environment_id
      return {
        type: 'text',
        value: `Selected remote environment: ${selected.name} (${selected.environment_id})`,
      }
    }
    const list = envs
      .map(e => `  • ${e.name} (${e.environment_id}) [${e.kind || 'cloud'}]`)
      .join('\n')
    return {
      type: 'text',
      value: `Available remote environments:\n${list}`,
    }
  } catch (err) {
    return {
      type: 'text',
      value: `Failed to query remote environments: ${errorMessage(err)}`,
    }
  }
}

export const remoteEnvCommand: Command = {
  type: 'local',
  name: 'remote-env',
  description: 'List or select cloud execution environments for remote sessions',
  argumentHint: '[environment-id]',
  supportsNonInteractive: true,
  load: async () => ({ call: callRemoteEnvCommand }),
}
