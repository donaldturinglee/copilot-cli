import React from 'react'
import { RemoteEnvironmentDialog } from '../../components/remote_environment_dialog.js'
import type { Command, LocalJsxCommandCall } from '../../types/command.js'
import { errorMessage } from '../../utilities/errors.js'
import { selectRemoteEnvironment } from '../../utilities/teleport/environment_selection.js'
import { fetchEnvironments } from '../../utilities/teleport/environments.js'
import type { EnvironmentResource } from '../../utilities/teleport/types.js'

const callRemoteEnvCommand: LocalJsxCommandCall = async (
  onDone,
  _context,
  args,
) => {
  const preferred = args.trim() || undefined
  try {
    const envs: EnvironmentResource[] = await fetchEnvironments().catch(
      () => [],
    )
    if (preferred) {
      const selected = await selectRemoteEnvironment({
        preferredEnvironmentId: preferred,
      })
      process.env.COPILOT_CLI_ENVIRONMENT_ID = selected.environment_id
      onDone(
        `Selected remote environment: ${selected.name} (${selected.environment_id})`,
      )
      return null
    }
    return React.createElement(RemoteEnvironmentDialog, {
      environments: envs,
      selectedEnvironmentId: process.env.COPILOT_CLI_ENVIRONMENT_ID,
      onSelect: env => {
        process.env.COPILOT_CLI_ENVIRONMENT_ID = env.environment_id
        onDone(
          `Selected remote environment: ${env.name} (${env.environment_id})`,
        )
      },
      onCancel: () => onDone(undefined, { display: 'skip' }),
    })
  } catch (err) {
    onDone(`Failed to query remote environments: ${errorMessage(err)}`)
    return null
  }
}

export const remoteEnvCommand: Command = {
  type: 'local-jsx',
  name: 'remote-env',
  description: 'List or select cloud execution environments for remote sessions',
  argumentHint: '[environment-id]',
  load: async () => ({ call: callRemoteEnvCommand }),
}
