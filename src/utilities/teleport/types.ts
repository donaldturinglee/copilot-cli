import type { ContentBlockParam } from '@anthropic-ai/sdk/resources/messages.mjs'
import { z } from 'zod/v4'

export type RemoteMessageContent = string | ContentBlockParam[]

export type TeleportRemoteResponse = {
  id: string
  title: string
}

export type GitRepositorySource = {
  type: 'git_repository'
  url: string
  revision?: string
  allow_unrestricted_git_push?: boolean
}

export type CodeSessionOutcome = {
  type: 'git_repository'
  git_info: {
    type: 'github'
    repo: string
    branches: string[]
  }
}

export type SessionContext = {
  sources: GitRepositorySource[]
  outcomes: CodeSessionOutcome[]
  model: string
}

export type CreateSessionPayload = {
  title: string | null
  events: Array<{
    type: 'event'
    data: {
      uuid: string
      session_id: string
      type: 'user'
      parent_tool_use_id: null
      message: { role: 'user'; content: RemoteMessageContent }
    }
  }>
  session_context: SessionContext
  environment_id: string
}

export type CodeSessionEvent = {
  uuid?: string
  type: string
  subtype?: string
  session_id?: string
  parent_tool_use_id?: string | null
  message?: {
    role?: string
    content?: unknown
  }
  result?: string
  error?: unknown
  data?: Record<string, unknown>
}

export type EventsResponse = {
  data: CodeSessionEvent[]
  has_more: boolean
  first_id?: string | null
  last_id?: string | null
}

export const EnvironmentResourceSchema = z.object({
  kind: z.string(),
  environment_id: z.string(),
  name: z.string(),
  created_at: z.string().optional(),
  state: z.string().optional(),
  config: z.record(z.string(), z.unknown()).nullable().optional(),
})

export type EnvironmentResource = z.infer<typeof EnvironmentResourceSchema>

export const EnvironmentsResponseSchema = z.object({
  environments: z.array(EnvironmentResourceSchema),
  has_more: z.boolean().optional(),
  first_id: z.string().nullable().optional(),
  last_id: z.string().nullable().optional(),
})

export type EnvironmentsResponse = z.infer<typeof EnvironmentsResponseSchema>

export type GitBundleTier = 'full' | 'shallow_30d' | 'single_commit'

export type ExportedGitBundleResult = {
  bundlePath: string
  diffPatchPath: string | null
  tier: GitBundleTier
  sizeBytes: number
  headSha: string
  branchName: string | null
  cleanup: () => Promise<void>
}

export type ReplayGitBundleResult = {
  headSha: string
  branchName: string | null
  appliedUncommittedPatch: boolean
}

export type CreateBundleResult =
  | {
      success: true
      fileId: string
      branchName: string
      commitSha: string
      hasUncommittedChanges: boolean
      tier: GitBundleTier
      sizeBytes: number
    }
  | {
      success: false
      error: string
    }

export type RepoValidationStatus =
  | 'match'
  | 'mismatch'
  | 'not_in_repo'
  | 'no_repo_required'
  | 'error'

export type RepoValidationResult = {
  status: RepoValidationStatus
  sessionRepo?: string
  currentRepo?: string
  errorMessage?: string
}
