import type { Command } from '../../types/command.js'

export const tasksCommand: Command = {
  type: 'local-jsx',
  name: 'tasks',
  aliases: ['bashes'],
  description: 'List and manage background tasks',
  isEnabled: () => true,
  isHidden: false,
  immediate: true,
  load: () => import('./tasks.js'),
  userFacingName() {
    return 'tasks'
  },
}

export { tasksCommand as tasks }
