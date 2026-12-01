import type { Command } from '../../types/command.js'

export const agentsCommand: Command = {
  type: 'local-jsx',
  name: 'agents',
  description: 'Manage custom and built-in subagents',
  isEnabled: () => true,
  isHidden: false,
  immediate: true,
  load: () => import('./agents.js'),
  userFacingName() {
    return 'agents'
  },
}

export { agentsCommand as agents }
