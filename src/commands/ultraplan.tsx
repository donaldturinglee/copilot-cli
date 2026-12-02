import { spawnRemoteAgentTask } from '../tasks/remote_agent_task/remote_agent_task.js'
import type {
  Command,
  LocalCommandCall,
  LocalCommandResult,
} from '../types/command.js'
import { errorMessage } from '../utilities/errors.js'
import { buildUltraplanPrompt } from '../utilities/ultraplan/ultraplan.js'

const callUltraplanCommand: LocalCommandCall = async (
  args,
  context,
): Promise<LocalCommandResult> => {
  const userRequest = args.trim()
  if (!userRequest) {
    return {
      type: 'text',
      value: 'Usage: /ultraplan <task description>',
    }
  }
  if (!context.setAppState) {
    return {
      type: 'text',
      value: 'Ultraplan requires an interactive session state store.',
    }
  }

  const prompt = buildUltraplanPrompt(userRequest)
  try {
    const launched = await spawnRemoteAgentTask({
      command: prompt,
      title: `Ultraplan: ${userRequest.slice(0, 60)}`,
      remoteTaskType: 'ultraplan',
      isUltraplan: true,
      setAppState:
        context.setAppState as Parameters<typeof spawnRemoteAgentTask>[0]['setAppState'],
    })
    return {
      type: 'text',
      value: `Launched Ultraplan cloud session (${launched.sessionId}): ${launched.sessionUrl}`,
    }
  } catch (err) {
    return {
      type: 'text',
      value: `Failed to launch Ultraplan session: ${errorMessage(err)}`,
    }
  }
}

export const ultraplanCommand: Command = {
  type: 'local',
  name: 'ultraplan',
  description: 'Launch an asynchronous cloud Ultraplan architecture & planning session',
  argumentHint: '<task-description>',
  supportsNonInteractive: false,
  load: async () => ({ call: callUltraplanCommand }),
}
