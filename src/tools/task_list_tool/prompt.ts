export const TASK_LIST_TOOL_DESCRIPTION =
  'List all tasks and unresolved dependencies in the shared task list'

export function getTaskListPrompt(): string {
  return `# TaskList

Lists all tasks in the shared task board along with their \`status\`, \`owner\`, and any unresolved \`blockedBy\` task IDs (blockers already marked \`completed\` are automatically filtered out).
`
}
