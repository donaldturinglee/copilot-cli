import { TASK_CREATE_TOOL_NAME } from '../task_create_tool/constants.js'
import { TASK_LIST_TOOL_NAME } from '../task_list_tool/constants.js'
import { TASK_UPDATE_TOOL_NAME } from '../task_update_tool/constants.js'
import { SEND_MESSAGE_TOOL_NAME } from '../send_message_tool/constants.js'
import { TEAM_DELETE_TOOL_NAME } from '../team_delete_tool/constants.js'

export const TEAM_CREATE_TOOL_DESCRIPTION =
  'Create a new swarm team and shared task list for multi-agent collaboration'

export function getTeamCreatePrompt(): string {
  return `# TeamCreate

Creates a new team configuration (\`~/.copilot/teams/{team-name}/config.json\`) and corresponding shared task board directory (\`~/.copilot/tasks/{team-name}/\`) with you registered as \`team-lead\`.

## When to Use
- Parallel multi-agent research, implementation, or code review where workers need direct peer/lead messaging and a shared task list.
- Coordinating teammates spawned via the \`Agent\` tool with \`team_name\` and \`name\`.

## Workflow
1. Call \`TeamCreate\` with a descriptive \`team_name\`.
2. Populate work items with \`${TASK_CREATE_TOOL_NAME}\` and wire dependencies with \`${TASK_UPDATE_TOOL_NAME}\`.
3. Spawn teammates on the team and coordinate via \`${SEND_MESSAGE_TOOL_NAME}\` and \`${TASK_LIST_TOOL_NAME}\`.
4. When work is complete, shut down teammates with \`${SEND_MESSAGE_TOOL_NAME}\` (\`type: "shutdown_request"\`) and clean up with \`${TEAM_DELETE_TOOL_NAME}\`.
`
}
