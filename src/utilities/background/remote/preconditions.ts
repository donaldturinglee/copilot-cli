import { resolveOrganizationUuid } from '../../../services/api/session_ingress.js'
import { getClaudeAiOauthTokens } from '../../auth.js'
import { detectCurrentRepository } from '../../detect_repository.js'
import { findGitRoot, getIsClean } from '../../git.js'
import { fetchEnvironments } from '../../teleport/environments.js'

export type RemotePreconditionIssue =
  | 'not_authenticated'
  | 'missing_org_uuid'
  | 'not_in_git_repo'
  | 'missing_github_remote'
  | 'no_environments'

export type RemotePreconditionCheckResult = {
  eligible: boolean
  issues: RemotePreconditionIssue[]
  hasUncommittedChanges: boolean
  repository: string | null
}

export async function checkRemotePreconditions(options?: {
  requireGitRepo?: boolean
  checkEnvironments?: boolean
}): Promise<RemotePreconditionCheckResult> {
  const issues: RemotePreconditionIssue[] = []

  const tokens = getClaudeAiOauthTokens()
  if (!tokens?.accessToken) {
    issues.push('not_authenticated')
  }

  const orgUuid = resolveOrganizationUuid()
  if (!orgUuid) {
    issues.push('missing_org_uuid')
  }

  let repository: string | null = null
  let hasUncommittedChanges = false
  const gitRoot = findGitRoot(process.cwd())
  if (!gitRoot) {
    if (options?.requireGitRepo !== false) {
      issues.push('not_in_git_repo')
    }
  } else {
    const detected = await detectCurrentRepository()
    if (detected) {
      repository = detected
    } else if (options?.requireGitRepo !== false) {
      issues.push('missing_github_remote')
    }
    const clean = await getIsClean(gitRoot)
    hasUncommittedChanges = !clean
  }

  if (options?.checkEnvironments && issues.length === 0) {
    try {
      const envs = await fetchEnvironments()
      if (envs.length === 0) {
        issues.push('no_environments')
      }
    } catch {
      issues.push('no_environments')
    }
  }

  return {
    eligible: issues.length === 0,
    issues,
    hasUncommittedChanges,
    repository,
  }
}

export async function checkEligibleForRemote(): Promise<{
  eligible: boolean
  reason?: string
}> {
  const result = await checkRemotePreconditions({ requireGitRepo: false })
  if (result.eligible) {
    return { eligible: true }
  }
  const first = result.issues[0]
  switch (first) {
    case 'not_authenticated':
      return {
        eligible: false,
        reason: 'Remote sessions require Claude.ai OAuth login (/login).',
      }
    case 'missing_org_uuid':
      return {
        eligible: false,
        reason: 'Could not determine organization UUID for remote session.',
      }
    default:
      return {
        eligible: false,
        reason: `Remote precondition not met: ${first}`,
      }
  }
}
