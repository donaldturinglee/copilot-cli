import { SEND_MESSAGE_TOOL_NAME } from '../send_message_tool/constants.js'

export const TEAM_DELETE_TOOL_DESCRIPTION =
  'Clean up team configuration and shared task directories after all teammates have shut down'

export function getTeamDeletePrompt(): string {
  return `# TeamDelete

Removes the active team's configuration directory (\`~/.copilot/teams/{team-name}/\`) and shared task list directory (\`~/.copilot/tasks/{team-name}/\`), and clears \`teamContext\` from session state.

**IMPORTANT**: \`TeamDelete\` fails if any teammates are still active. Gracefully terminate all teammates via \`${SEND_MESSAGE_TOOL_NAME}\` with \`type: "shutdown_request"\` and wait for them to finish before calling \`TeamDelete\`.
`
}
