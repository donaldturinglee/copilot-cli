/**
 * System description and usage prompt for `REPLTool`.
 */

export const REPL_TOOL_DESCRIPTION =
  'Execute an isolated async JavaScript snippet in a sandboxed VM context with permission-checked workspace tool helpers.'

export const REPL_TOOL_PROMPT = `Use the REPL tool to run multi-step programmatic inspections or transformations in an isolated JavaScript VM without ambient OS, filesystem, or network globals.

Available globals inside the REPL snippet:
- \`console.log(...args)\` / \`print(...args)\`: Captures formatted lines into \`stdout\`.
- \`await readFile(path)\`: Reads text file contents via the workspace FileRead/Read tool.
- \`await writeFile(path, content)\`: Writes file contents via the workspace FileWrite/Write tool.
- \`await listFiles(pattern, path?)\`: Lists matching files via the workspace Glob tool.
- \`await runTool(toolName, args)\`: Invokes an enabled tool from the active tool pool.

All helper calls enforce the active session's permission rules and abort immediately on cancellation or timeout.`
