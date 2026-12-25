/**
 * Agent-scoped persistent memory (`user`, `project`, `local`) under
 * `~/.copilot/agent-memory/` and `.copilot/agent-memory/`.
 */

import { join, normalize, resolve, sep } from 'path'
import { getProjectRoot } from '../../bootstrap/state.js'
import {
  buildMemoryPrompt,
  ensureMemoryDirExists,
} from '../../memdir/memdir.js'
import { getMemoryBaseDir } from '../../memdir/paths.js'
import { getCwd } from '../../utilities/cwd.js'
import { findCanonicalGitRoot } from '../../utilities/git.js'
import { sanitizePath } from '../../utilities/path.js'

export type AgentMemoryScope = 'user' | 'project' | 'local'

function sanitizeAgentTypeForPath(agentType: string): string {
  return agentType.replace(/[:\\/]/g, '-')
}

function getRemoteMemoryDir(): string | undefined {
  return (
    process.env.COPILOT_CLI_REMOTE_MEMORY_DIR ||
    process.env.COPILOT_CLI_REMOTE_MEMORY_DIR
  )
}

function getLocalAgentMemoryDir(dirName: string): string {
  const remoteDir = getRemoteMemoryDir()
  if (remoteDir) {
    return (
      join(
        remoteDir,
        'projects',
        sanitizePath(
          findCanonicalGitRoot(getProjectRoot()) ?? getProjectRoot(),
        ),
        'agent-memory-local',
        dirName,
      ) + sep
    )
  }
  return join(getCwd(), '.copilot', 'agent-memory-local', dirName) + sep
}

/**
 * Returns the persistent memory directory for `agentType` and `scope`:
 * - `'user'`: `<memoryBase>/agent-memory/<agentType>/` (`~/.copilot/agent-memory/<agentType>/`)
 * - `'project'`: `<cwd>/.copilot/agent-memory/<agentType>/`
 * - `'local'`: `<cwd>/.copilot/agent-memory-local/<agentType>/`
 */
export function getAgentMemoryDir(
  agentType: string,
  scope: AgentMemoryScope,
): string {
  const dirName = sanitizeAgentTypeForPath(agentType)
  switch (scope) {
    case 'project':
      return join(getCwd(), '.copilot', 'agent-memory', dirName) + sep
    case 'local':
      return getLocalAgentMemoryDir(dirName)
    case 'user':
      return join(getMemoryBaseDir(), 'agent-memory', dirName) + sep
  }
}

function startsWithNormalizedPrefix(target: string, prefix: string): boolean {
  if (process.platform === 'win32') {
    return target.toLowerCase().startsWith(prefix.toLowerCase())
  }
  return target.startsWith(prefix)
}

/**
 * Checks whether `absolutePath` resides inside any agent-memory directory.
 */
export function isAgentMemoryPath(absolutePath: string): boolean {
  const normalizedPath = normalize(resolve(absolutePath))
  const memoryBase = normalize(resolve(getMemoryBaseDir()))

  if (
    startsWithNormalizedPrefix(
      normalizedPath,
      join(memoryBase, 'agent-memory') + sep,
    )
  ) {
    return true
  }

  const cwdNormalized = normalize(resolve(getCwd()))
  if (
    startsWithNormalizedPrefix(
      normalizedPath,
      join(cwdNormalized, '.copilot', 'agent-memory') + sep,
    )
  ) {
    return true
  }

  const remoteDir = getRemoteMemoryDir()
  if (remoteDir) {
    const normRemote = normalize(resolve(remoteDir))
    if (
      normalizedPath
        .toLowerCase()
        .includes((sep + 'agent-memory-local' + sep).toLowerCase()) &&
      startsWithNormalizedPrefix(normalizedPath, join(normRemote, 'projects') + sep)
    ) {
      return true
    }
  } else if (
    startsWithNormalizedPrefix(
      normalizedPath,
      join(cwdNormalized, '.copilot', 'agent-memory-local') + sep,
    )
  ) {
    return true
  }

  return false
}

export function getAgentMemoryEntrypoint(
  agentType: string,
  scope: AgentMemoryScope,
): string {
  return join(getAgentMemoryDir(agentType, scope), 'MEMORY.md')
}

export function getMemoryScopeDisplay(
  memory: AgentMemoryScope | undefined,
): string {
  switch (memory) {
    case 'user':
      return `User (${join(getMemoryBaseDir(), 'agent-memory')}/)`
    case 'project':
      return 'Project (.copilot/agent-memory/)'
    case 'local':
      return `Local (${getLocalAgentMemoryDir('...')})`
    default:
      return 'None'
  }
}

/**
 * Builds the persistent agent memory prompt section and ensures the agent's
 * memory directory exists on disk.
 */
export function loadAgentMemoryPrompt(
  agentType: string,
  scope: AgentMemoryScope,
): string {
  let scopeNote: string
  switch (scope) {
    case 'user':
      scopeNote =
        '- Since this memory is user-scope, keep learnings general since they apply across all projects'
      break
    case 'project':
      scopeNote =
        '- Since this memory is project-scope and shared with your team via version control, tailor your memories to this project'
      break
    case 'local':
      scopeNote =
        '- Since this memory is local-scope (not checked into version control), tailor your memories to this project and machine'
      break
  }

  const memoryDir = getAgentMemoryDir(agentType, scope)
  void ensureMemoryDirExists(memoryDir)

  const extraEnv =
    process.env.COPILOT_CLI_MEMORY_EXTRA_GUIDELINES ??
    process.env.COPILOT_COWORK_MEMORY_EXTRA_GUIDELINES
  const extraGuidelines =
    extraEnv && extraEnv.trim().length > 0
      ? `${scopeNote}\n${extraEnv.trim()}`
      : scopeNote

  return buildMemoryPrompt({
    displayName: 'Persistent Agent Memory',
    memoryDir,
    extraGuidelines,
  })
}
