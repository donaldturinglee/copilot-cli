import { randomUUID } from 'crypto'
import { getMainLoopModel } from './model/model.js'
import { detectCurrentRepository } from './detect_repository.js'
import { TeleportOperationError } from './errors.js'
import { getBranch } from './git.js'
import type { CodeSession } from '../services/api/session_ingress.js'
import type { Message } from '../types/message.js'
import {
  archiveRemoteCodeSession,
  createRemoteCodeSession,
  fetchRemoteSessionDetails,
  fetchRemoteSessionEvents,
  type RemoteMessageContent,
  sendEventToRemoteSession,
} from './teleport/api.js'
import { selectRemoteEnvironment } from './teleport/environment_selection.js'
import {
  checkOutTeleportedSessionBranch,
  extractSessionBranch,
  hydrateRemoteSessionTranscript,
  processMessagesForTeleportResume,
  validateSessionRepository,
} from './teleport/session_hydration.js'
import type {
  CodeSessionOutcome,
  CreateSessionPayload,
  EventsResponse,
  GitRepositorySource,
  TeleportRemoteResponse,
} from './teleport/types.js'

export {
  checkOutTeleportedSessionBranch,
  processMessagesForTeleportResume,
  type RemoteMessageContent,
  sendEventToRemoteSession,
  validateSessionRepository,
}

export type CreateRemoteSessionOptions = {
  initialMessage?: RemoteMessageContent | null
  description?: string
  title?: string
  model?: string
  branchName?: string
  environmentId?: string
  baseUrl?: string
  signal?: AbortSignal
}

/**
 * Creates a remote CCR code session with git repository context and optional
 * initial user prompt event.
 */
export async function createRemoteSession(
  options: CreateRemoteSessionOptions = {},
): Promise<TeleportRemoteResponse> {
  const env = await selectRemoteEnvironment({
    preferredEnvironmentId: options.environmentId,
    baseUrl: options.baseUrl,
  })

  const repo = await detectCurrentRepository()
  const currentBranch = options.branchName ?? (await getBranch())

  const sources: GitRepositorySource[] = []
  const outcomes: CodeSessionOutcome[] = []

  if (repo) {
    const repoSlug = repo
    sources.push({
      type: 'git_repository',
      url: `https://github.com/${repoSlug}.git`,
      ...(currentBranch && currentBranch !== 'HEAD'
        ? { revision: currentBranch }
        : {}),
    })
    outcomes.push({
      type: 'git_repository',
      git_info: {
        type: 'github',
        repo: repoSlug,
        branches: [
          currentBranch && currentBranch !== 'HEAD'
            ? `claude/${currentBranch}`
            : `claude/session-${Date.now()}`,
        ],
      },
    })
  }

  const resolvedTitle =
    options.title ??
    options.description ??
    (typeof options.initialMessage === 'string'
      ? options.initialMessage.slice(0, 80)
      : 'Remote Session')

  const events: CreateSessionPayload['events'] = []
  if (options.initialMessage) {
    events.push({
      type: 'event',
      data: {
        uuid: randomUUID(),
        session_id: '',
        type: 'user',
        parent_tool_use_id: null,
        message: {
          role: 'user',
          content: options.initialMessage,
        },
      },
    })
  }

  const payload: CreateSessionPayload = {
    title: resolvedTitle,
    events,
    session_context: {
      sources,
      outcomes,
      model: options.model ?? getMainLoopModel(),
    },
    environment_id: env.environment_id,
  }

  return createRemoteCodeSession(payload, {
    baseUrl: options.baseUrl,
    signal: options.signal,
  })
}

export type TeleportToRemoteOptions = CreateRemoteSessionOptions & {
  onProgress?: (step: string) => void
}

/**
 * Teleports the current local workspace/prompt to a remote CCR session.
 */
export async function teleportToRemote(
  options: TeleportToRemoteOptions,
): Promise<TeleportRemoteResponse> {
  options.onProgress?.('Selecting cloud environment…')
  const created = await createRemoteSession(options)
  options.onProgress?.('Session created')
  return created
}

export type ResumeTeleportResult = {
  session: CodeSession
  messages: Message[]
  branchName: string | null
  branchError?: string
}

/**
 * Resumes a remote session locally by validating repository match, checking out
 * the remote branch if present, and hydrating the conversation transcript.
 */
export async function teleportResumeCodeSession(
  sessionId: string,
  options?: {
    skipRepoValidation?: boolean
    skipBranchCheckout?: boolean
    baseUrl?: string
    onProgress?: (step: string) => void
  },
): Promise<ResumeTeleportResult> {
  options?.onProgress?.('Fetching remote session metadata…')
  const session = await fetchRemoteSessionDetails(sessionId, options?.baseUrl)

  if (!options?.skipRepoValidation) {
    options?.onProgress?.('Validating local git repository…')
    const validation = await validateSessionRepository(session)
    if (validation.status === 'not_in_repo') {
      throw new TeleportOperationError(
        `Session requires repository ${validation.sessionRepo}, but current directory is not a git repository.`,
        `Clone ${validation.sessionRepo} first before resuming session ${sessionId}.`,
      )
    }
    if (validation.status === 'mismatch') {
      throw new TeleportOperationError(
        `Repository mismatch: session belongs to ${validation.sessionRepo}, current repo is ${validation.currentRepo ?? 'unknown'}.`,
        `Switch to ${validation.sessionRepo} to resume session ${sessionId}.`,
      )
    }
  }

  const branchName = extractSessionBranch(session)
  let branchError: string | undefined
  if (branchName && !options?.skipBranchCheckout) {
    options?.onProgress?.(`Checking out branch ${branchName}…`)
    const checkout = await checkOutTeleportedSessionBranch(branchName)
    if (!checkout.success) {
      branchError = checkout.error
    }
  }

  options?.onProgress?.('Hydrating session transcript…')
  const allEvents = await pollRemoteSessionEvents(sessionId, {
    baseUrl: options?.baseUrl,
  })
  const rawMessages = hydrateRemoteSessionTranscript(allEvents.data)
  const messages = processMessagesForTeleportResume(rawMessages, sessionId)

  return {
    session,
    messages,
    branchName,
    ...(branchError ? { branchError } : {}),
  }
}

export { teleportResumeCodeSession as resumeTeleportSession }

export async function pollRemoteSessionEvents(
  sessionId: string,
  options?: { afterId?: string | null; baseUrl?: string },
): Promise<EventsResponse> {
  return fetchRemoteSessionEvents(sessionId, {
    afterId: options?.afterId,
    baseUrl: options?.baseUrl,
  })
}

export async function archiveRemoteSession(
  sessionId: string,
  options?: { baseUrl?: string },
): Promise<boolean> {
  return archiveRemoteCodeSession(sessionId, options)
}
