export const TASK_UPDATE_TOOL_DESCRIPTION =
  'Update a task status, owner, details, or dependencies in the shared task list'

export function getTaskUpdatePrompt(): string {
  return `# TaskUpdate

Updates an existing task on the shared task board (\`~/.copilot/tasks/<taskListId>/\`).

## Supported Updates
- \`status\`: \`"pending"\` | \`"in_progress"\` | \`"completed"\` | \`"deleted"\`
- \`owner\`: Assign or claim the task for an agent name
- \`subject\`, \`description\`, \`activeForm\`, \`metadata\` (setting a metadata key to \`null\` deletes that key)
- \`addBlocks\` / \`addBlockedBy\`: Adds bidirectional task dependency edges
`
}
