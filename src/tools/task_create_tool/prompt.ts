export const TASK_CREATE_TOOL_DESCRIPTION =
  'Create a new structured task in the shared task list'

export function getTaskCreatePrompt(): string {
  return `# TaskCreate

Creates a new task in the shared task board (\`~/.copilot/tasks/<taskListId>/\`) with status \`pending\`.

## Fields
- \`subject\` (required): Imperative title of the task (e.g., "Implement token validation").
- \`description\` (required): Detailed acceptance criteria, file paths, and context so any teammate claiming the task can execute it independently.
- \`activeForm\` (optional): Present-continuous spinner text shown while \`in_progress\` (e.g., "Implementing token validation").
- \`metadata\` (optional): Arbitrary key-value object attached to the task.
`
}
