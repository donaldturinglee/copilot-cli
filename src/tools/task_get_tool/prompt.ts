export const TASK_GET_TOOL_DESCRIPTION =
  'Retrieve full details of a task by ID from the shared task list'

export function getTaskGetPrompt(): string {
  return `# TaskGet

Reads a single task by \`taskId\` from the shared task board, including its full \`description\`, \`status\`, \`owner\`, \`blocks\`, and \`blockedBy\` dependency arrays.
`
}
