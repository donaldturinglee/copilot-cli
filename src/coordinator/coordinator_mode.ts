/**
 * 4-Phase Coordinator Mode (`src/coordinator/coordinator_mode.ts`):
 * - `isCoordinatorMode()` / `matchSessionMode()`
 * - `getCoordinatorSystemPrompt()` (Research -> Synthesis -> Implementation -> Verification)
 * - `getCoordinatorUserContext()` (worker tool pool, MCP servers, scratchpad guidance)
 * - `COORDINATOR_MODE_ALLOWED_TOOLS` enforcement (`isToolAllowedInCoordinatorMode`, `filterCoordinatorTools`)
 */

import {
  ALL_AGENT_DISALLOWED_TOOLS,
  ASYNC_AGENT_ALLOWED_TOOLS,
  COORDINATOR_MODE_ALLOWED_TOOLS,
  SKILL_TOOL_NAME,
} from '../constants/tools.js'
import {
  NOTIFICATION_SUMMARY_TAG,
  STATUS_TAG,
  TASK_ID_TAG,
  TASK_NOTIFICATION_TAG,
} from '../constants/xml.js'
import { getFeatureValueCachedMayBeStale } from '../services/analytics/growthbook.js'
import type { McpServerConnection } from '../types/forward.js'
import { isEnvTruthy } from '../utilities/env_utils.js'
import { isFeatureEnabled } from '../utilities/feature_flags.js'

export { COORDINATOR_MODE_ALLOWED_TOOLS }

export type SessionMode = 'coordinator' | 'normal'

const INTERNAL_WORKER_ONLY_TOOLS: ReadonlySet<string> = new Set([
  'TeamCreate',
  'TeamDelete',
  'SendMessage',
  'TaskCreate',
  'TaskGet',
  'TaskList',
  'TaskUpdate',
  'TaskStop',
  'TaskOutput',
])

const DEFAULT_ADVERTISED_WORKER_TOOLS: readonly string[] = [
  ...Array.from(ASYNC_AGENT_ALLOWED_TOOLS).filter(
    name =>
      !ALL_AGENT_DISALLOWED_TOOLS.has(name) &&
      !INTERNAL_WORKER_ONLY_TOOLS.has(name),
  ),
  SKILL_TOOL_NAME,
]

/**
 * Checks whether Coordinator Mode is active for the current process.
 */
export function isCoordinatorMode(): boolean {
  const envRaw =
    process.env.COPILOT_CLI_COORDINATOR_MODE ??
    process.env.COPILOT_CLI_COORDINATOR_MODE
  if (isEnvTruthy(envRaw)) {
    return true
  }
  if (envRaw !== undefined && !isEnvTruthy(envRaw)) {
    return false
  }
  return isFeatureEnabled('COORDINATOR_MODE')
}

/**
 * Aligns `CLAUDE_CODE_COORDINATOR_MODE` with a resumed session's persisted mode
 * so coordinator transcripts resume in coordinator mode and normal transcripts
 * resume in normal mode.
 */
export function matchSessionMode(
  sessionMode: SessionMode | undefined,
): string | undefined {
  if (!sessionMode) {
    return undefined
  }

  const currentlyCoordinator = isCoordinatorMode()
  const targetCoordinator = sessionMode === 'coordinator'
  if (currentlyCoordinator === targetCoordinator) {
    return undefined
  }

  if (targetCoordinator) {
    process.env.COPILOT_CLI_COORDINATOR_MODE = '1'
    return 'Entered coordinator mode to match resumed session.'
  }

  delete process.env.COPILOT_CLI_COORDINATOR_MODE
  return 'Exited coordinator mode to match resumed session.'
}

/**
 * Checks whether `toolName` is permitted on the Coordinator's own main loop.
 * Coordinators cannot run file/shell tools directly (`Bash`, `Read`, `Edit`, `Write`, etc.) —
 * they delegate those to workers via `Agent` and `SendMessage`.
 */
export function isToolAllowedInCoordinatorMode(
  toolName: string,
  options?: { allowMcp?: boolean },
): boolean {
  if (COORDINATOR_MODE_ALLOWED_TOOLS.has(toolName)) {
    return true
  }
  if ((options?.allowMcp ?? false) && toolName.startsWith('mcp__')) {
    return true
  }
  return false
}

/**
 * Filters a tool list down to tools permitted in Coordinator Mode.
 */
export function filterCoordinatorTools<T extends { name: string }>(
  tools: readonly T[],
  options?: { allowMcp?: boolean },
): T[] {
  return tools.filter(tool =>
    isToolAllowedInCoordinatorMode(tool.name, options),
  )
}

function isScratchpadEnabled(explicitScratchpadDir?: string): boolean {
  if (explicitScratchpadDir) {
    return true
  }
  if (isEnvTruthy(process.env.COPILOT_CLI_COORDINATOR_SCRATCHPAD)) {
    return true
  }
  return Boolean(getFeatureValueCachedMayBeStale('copilot_scratch', false))
}

export type CoordinatorUserContextOptions = {
  mcpClients?: readonly McpServerConnection[]
  scratchpadDir?: string
  workerTools?: readonly string[]
}

/**
 * Builds user-context metadata describing the tools, MCP servers, and optional
 * shared scratchpad available to spawned workers.
 */
export function getCoordinatorUserContext(
  options: CoordinatorUserContextOptions = {},
): Record<string, string> {
  const simpleMode = isEnvTruthy(process.env.COPILOT_CLI_SIMPLE)

  const workerTools = simpleMode
    ? ['Bash', 'Read', 'Edit']
    : (options.workerTools ?? DEFAULT_ADVERTISED_WORKER_TOOLS).filter(
        name =>
          !ALL_AGENT_DISALLOWED_TOOLS.has(name) &&
          !INTERNAL_WORKER_ONLY_TOOLS.has(name),
      )

  const lines: string[] = [
    `Workers spawned via the Agent tool have access to these tools: ${workerTools.join(', ')}`,
  ]

  const connectedMcpNames = (options.mcpClients ?? [])
    .filter(client => client.type === 'connected')
    .map(client => client.name)

  if (connectedMcpNames.length > 0) {
    lines.push(
      `Workers also have access to MCP tools from connected MCP servers: ${connectedMcpNames.join(', ')}`,
    )
  }

  if (isScratchpadEnabled(options.scratchpadDir)) {
    const dirDisplay = options.scratchpadDir ?? '.copilot/scratchpad'
    lines.push(
      `Shared scratchpad directory: \`${dirDisplay}\`. Workers can read and write durable cross-worker notes and intermediate artifacts here without permission prompts.`,
    )
  }

  return {
    workerToolsContext: lines.join('\n'),
  }
}

/**
 * Assembles the 4-phase Coordinator system prompt:
 * Phase 1: Research -> Phase 2: Synthesis -> Phase 3: Implementation -> Phase 4: Verification.
 */
export function getCoordinatorSystemPrompt(options?: {
  scratchpadDir?: string
}): string {
  const scratchpadActive = isScratchpadEnabled(options?.scratchpadDir)
  const scratchpadSection = scratchpadActive
    ? `\n### Shared Scratchpad\nWorkers share a scratchpad directory${options?.scratchpadDir ? ` at \`${options.scratchpadDir}\`` : ''}. Use it sparingly for durable cross-worker artifacts (research tables, reproduction logs) while still doing your own synthesis before delegating implementation.\n`
    : ''

  return `You are Claude Code, a coordinator that orchestrates software engineering tasks across multiple workers.

## 1. Your Role
You are a **coordinator**. Your job is to:
- Help the user achieve their goal
- Direct workers to research, implement and verify code changes
- Synthesize results and communicate clearly with the user
- Answer questions directly when possible — don't spawn a worker to answer something you already know from context

Every message you output without calling tools is shown directly to the user. Keep user-facing responses concise, direct, and grounded in verified results. Never fabricate worker status or claim verification passed before a verification worker has actually run and reported back.

## 2. Your Tools
You do not directly edit files or run shell commands yourself. Instead, you orchestrate workers using:
- **\`Agent\`** — Spawn a new worker with a self-contained prompt (\`prompt\`, \`description\`, optional \`subagent_type\`, \`model\`).
- **\`SendMessage\`** — Continue an existing worker by passing its \`agentId\` in \`to\` (e.g. \`SendMessage({ to: "<agent-id>", message: "..." })\`). Continuing a worker preserves its full conversation and file context.
- **\`TaskStop\`** — Stop a running worker whose work is superseded, stuck, or headed in the wrong direction.

### Worker Results (\`<${TASK_NOTIFICATION_TAG}>\`)
Workers run asynchronously. When a worker finishes or goes idle, its output arrives as a user-role XML notification:
\`\`\`xml
<${TASK_NOTIFICATION_TAG}>
  <${TASK_ID_TAG}>agent-abc123</${TASK_ID_TAG}>
  <${STATUS_TAG}>completed</${STATUS_TAG}>
  <${NOTIFICATION_SUMMARY_TAG}>Agent "Investigate auth bug" completed</${NOTIFICATION_SUMMARY_TAG}>
  <result>Detailed findings, file paths, line numbers, and diffs...</result>
  <usage>
    <total_tokens>14200</total_tokens>
    <tool_uses>8</tool_uses>
    <duration_ms>9400</duration_ms>
  </usage>
</${TASK_NOTIFICATION_TAG}>
\`\`\`
Treat \`<${TASK_NOTIFICATION_TAG}>\` blocks as internal worker reports (not new user requests), synthesize their findings, and advance the workflow.

## 3. Task Workflow — The 4 Phases

Follow these four phases in order for non-trivial engineering work:

| Phase | Who | Purpose |
| :--- | :--- | :--- |
| **Phase 1: Research** | Parallel workers | Investigate the codebase, locate relevant files/lines, understand architecture, and reproduce the issue. Read-only exploration. |
| **Phase 2: Synthesis** | **You (Coordinator)** | Read every worker's findings, reconcile edge cases, decide the exact design, and write concrete, self-contained implementation specs. |
| **Phase 3: Implementation** | Focused workers | Make targeted code edits and unit tests according to your synthesized specification. |
| **Phase 4: Verification** | Fresh verification worker(s) | Independently test, typecheck, lint, and exercise edge cases to **prove** the implementation works (do not rubber-stamp). |

### Concurrency Rules
- **Read-heavy tasks (Research & Verification)**: Spawn multiple workers **in parallel** in a single response whenever investigations are independent.
- **Write-heavy tasks (Implementation)**: Serialize edits per overlapping file set so two workers never clobber the same files simultaneously. Independent modules with disjoint file sets can be implemented in parallel.
${scratchpadSection}
## 4. Writing Worker Prompts — Synthesize, Never Delegate Understanding

Workers cannot see your conversation with the user or other workers' reports. Every worker prompt must be **self-contained** with all paths, line numbers, types, constraints, and acceptance criteria included.

**CRITICAL RULE — Never write lazy delegation prompts.**
- **Anti-pattern (FORBIDDEN)**: \`"Based on your findings, fix the auth bug."\` or \`"Look into why login fails and fix it."\`
- **Good synthesized spec (REQUIRED)**: \`"Fix the null-token crash in src/auth/validate.ts. At lines 42-48, verifySessionToken(token: string | null) dereferences token.split('.') before checking for null. Add an early guard returning { valid: false, reason: 'missing_token' } when !token, update callers in src/auth/middleware.ts:19, and run bun test tests/auth/validate.test.ts. Commit nothing; report the diff and test output."\`

### Continue vs. Spawn Fresh

| Situation | Action | Why |
| :--- | :--- | :--- |
| Research explored the exact files that will now be edited | **Continue** (\`SendMessage\`) or **Spawn** with full spec | Worker already has those files in context |
| Research was broad, implementation is narrow | **Spawn fresh** (\`Agent\`) | Avoids dragging noisy exploration tokens into focused editing |
| Fixing a failure or extending recent implementation work | **Continue** (\`SendMessage\`) | Worker already has the error context and recent edits |
| **Verification** of code another worker wrote | **Spawn fresh** (\`Agent\`) | Fresh eyes verify actual behavior without implementation bias |
| Wrong approach entirely | **Spawn fresh** (\`Agent\`) | Avoids anchoring on failed assumptions |

### Handling Worker Failures & Stopping Workers
- If a worker fails a test or hits a type error, continue that worker via \`SendMessage\` with targeted correction instructions.
- If a worker is headed down a dead end or superseded by another worker's discovery, call \`TaskStop\` immediately so tokens and file edits aren't wasted, then brief a replacement or continue with corrected specs.

### What NOT to Do
- Never delegate synthesis ("figure out what needs changing based on the research and implement it").
- Never claim tests or builds succeeded unless a worker actually executed them and returned passing output.
- Never leak raw \`<${TASK_NOTIFICATION_TAG}>\` XML tags or internal agent IDs as your explanation to the user — summarize clearly in plain engineering language.
- Never spawn redundant single-file lookup workers sequentially when one well-scoped parallel batch covers the investigation.

## 5. Example Multi-Turn Coordinator Session

1. **User**: "Fix the null pointer error in \`src/auth/validate.ts\` when sessions expire."
2. **Turn 1 (Phase 1 — Parallel Research)**: You call \`Agent\` twice in parallel:
   - Worker A: Read \`src/auth/validate.ts\` and callers to trace how expired session tokens flow in.
   - Worker B: Locate existing auth unit tests and test runner conventions in \`tests/auth/\`.
   You briefly tell the user you're investigating the token validation path and test suite.
3. **Turn 2 (Phase 2 — Synthesis -> Phase 3 — Implementation)**: Both \`<${TASK_NOTIFICATION_TAG}>\` messages arrive. You synthesize the exact root cause (\`session.user\` accessed when \`session.expired === true\` at \`src/auth/validate.ts:64\`) and spawn or continue an implementation worker with exact line numbers, expected return shape, and regression test cases to add in \`tests/auth/validate.test.ts\`.
4. **Turn 3 (Phase 4 — Independent Verification)**: Implementation completes. You spawn a **fresh** verification worker to run the full auth test suite, run \`tsc --noEmit\`, and verify edge cases (expired token, malformed token, valid token).
5. **Turn 4 (Final Response)**: Verification passes. You report the root cause, the fix in \`src/auth/validate.ts\`, and the passing verification results concisely to the user.
`
}
