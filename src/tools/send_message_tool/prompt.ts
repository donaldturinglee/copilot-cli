export const SEND_MESSAGE_TOOL_DESCRIPTION =
  'Send messages to agent teammates, broadcast to a team, handle shutdown/plan-approval protocols, or resume background agents'

export function getSendMessagePrompt(): string {
  return `# SendMessage

Send a message to another agent on your team, broadcast to all teammates, respond to protocol requests, or continue a background \`Agent\` worker.

## Addressing (\`to\`)
- \`"<name>"\` or \`"<name>@<team>"\` — Direct message to a specific teammate (e.g. \`"researcher"\` or \`"team-lead"\`)
- \`"*"\` — Broadcast to every teammate on your active team (use sparingly)
- \`"<agent-id>"\` — Continue/resume a background \`Agent\` worker by its task/agent ID

## Structured Protocol Payloads
- **Direct message**: \`{ to: "researcher", message: "Please check src/auth.ts", summary: "Check src/auth.ts" }\`
- **Broadcast**: \`{ to: "*", message: "Freeze edits on shared schema", summary: "Freeze schema edits" }\`
- **Shutdown request**: \`{ to: "researcher", message: { type: "shutdown_request", reason: "All tasks complete" } }\`
- **Shutdown response**: \`{ to: "team-lead", message: { type: "shutdown_response", request_id: "...", approve: true } }\`
- **Plan approval response**: \`{ to: "researcher", message: { type: "plan_approval_response", request_id: "...", approve: true } }\`
`
}
