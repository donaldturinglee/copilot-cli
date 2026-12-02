import type { BetaContentBlock } from '@anthropic-ai/sdk/resources/beta/messages/messages.mjs'
import type { ContentBlockParam } from '@anthropic-ai/sdk/resources/messages.mjs'
import type { UUID } from 'crypto'
import type { CodeSession } from '../../services/api/session_ingress.js'
import type { Message } from '../../types/message.js'
import { randomUUID } from '../crypto.js'
import { detectCurrentRepository } from '../detect_repository.js'
import { execFileNoThrowWithCwd } from '../exec_file_no_throw.js'
import { findGitRoot } from '../git.js'
import { createAssistantMessage, createUserMessage } from '../messages.js'
import type { CodeSessionEvent, RepoValidationResult } from './types.js'

function parseRepoSlugFromUrl(url: string): string | null {
  const httpsMatch = /github\.com[/:]([^/]+\/[^/.]+?)(?:\.git)?$/i.exec(
    url.trim(),
  )
  return httpsMatch?.[1] ?? null
}

export function extractSessionRepository(session: CodeSession): string | null {
  const outcomes = session.session_context?.outcomes ?? []
  for (const outcome of outcomes) {
    if (outcome.git_info?.repo) {
      return outcome.git_info.repo
    }
  }
  const sources = session.session_context?.sources ?? []
  for (const source of sources) {
    if (source.url) {
      const slug = parseRepoSlugFromUrl(source.url)
      if (slug) return slug
    }
  }
  return null
}

export function extractSessionBranch(session: CodeSession): string | null {
  const outcomes = session.session_context?.outcomes ?? []
  for (const outcome of outcomes) {
    const firstBranch = outcome.git_info?.branches?.[0]
    if (firstBranch) return firstBranch
  }
  const sources = session.session_context?.sources ?? []
  for (const source of sources) {
    if (source.revision) return source.revision
  }
  return null
}

export async function validateSessionRepository(
  session: CodeSession,
): Promise<RepoValidationResult> {
  const sessionRepo = extractSessionRepository(session)
  if (!sessionRepo) {
    return { status: 'no_repo_required' }
  }

  const gitRoot = findGitRoot(process.cwd())
  if (!gitRoot) {
    return {
      status: 'not_in_repo',
      sessionRepo,
    }
  }

  const detected = await detectCurrentRepository()
  if (!detected) {
    return {
      status: 'mismatch',
      sessionRepo,
    }
  }

  const currentRepo = detected
  if (currentRepo.toLowerCase() === sessionRepo.toLowerCase()) {
    return {
      status: 'match',
      sessionRepo,
      currentRepo,
    }
  }

  return {
    status: 'mismatch',
    sessionRepo,
    currentRepo,
  }
}

export async function checkOutTeleportedSessionBranch(
  branchName: string,
  cwd: string = process.cwd(),
): Promise<{ success: boolean; error?: string }> {
  const fetchRes = await execFileNoThrowWithCwd(
    'git',
    ['fetch', 'origin', branchName],
    { cwd },
  )
  if (fetchRes.code === 0) {
    const checkoutRemote = await execFileNoThrowWithCwd(
      'git',
      ['checkout', '-B', branchName, `origin/${branchName}`],
      { cwd },
    )
    if (checkoutRemote.code === 0) {
      return { success: true }
    }
  }

  const localCheckout = await execFileNoThrowWithCwd('git', ['checkout', branchName], {
    cwd,
  })
  if (localCheckout.code === 0) {
    return { success: true }
  }
  return {
    success: false,
    error: localCheckout.stderr.trim() || `Could not check out branch ${branchName}`,
  }
}

/**
 * Hydrates remote session events into normalized REPL `Message[]` entries.
 */
export function hydrateRemoteSessionTranscript(
  events: readonly CodeSessionEvent[],
): Message[] {
  const messages: Message[] = []
  const seen = new Set<string>()

  for (const ev of events) {
    const inner = ev.data ?? (ev as unknown as Record<string, unknown>)
    const uuid =
      typeof inner.uuid === 'string'
        ? inner.uuid
        : typeof ev.uuid === 'string'
          ? ev.uuid
          : undefined
    if (uuid) {
      if (seen.has(uuid)) continue
      seen.add(uuid)
    }

    const type = typeof inner.type === 'string' ? inner.type : ev.type
    const msgObj = (inner.message ?? ev.message) as
      | { role?: string; content?: unknown }
      | undefined
    const rawContent = msgObj?.content

    if (type === 'user' || msgObj?.role === 'user') {
      const content: string | ContentBlockParam[] =
        typeof rawContent === 'string'
          ? rawContent
          : Array.isArray(rawContent)
            ? (rawContent as ContentBlockParam[])
            : ''
      if (
        (typeof content === 'string' && content.length > 0) ||
        (Array.isArray(content) && content.length > 0)
      ) {
        messages.push(
          createUserMessage({
            content,
            uuid: (uuid as UUID | undefined) ?? randomUUID(),
          }),
        )
      }
    } else if (type === 'assistant' || msgObj?.role === 'assistant') {
      const content: string | BetaContentBlock[] =
        typeof rawContent === 'string'
          ? rawContent
          : Array.isArray(rawContent)
            ? (rawContent as BetaContentBlock[])
            : ''
      if (
        (typeof content === 'string' && content.length > 0) ||
        (Array.isArray(content) && content.length > 0)
      ) {
        messages.push(createAssistantMessage({ content }))
      }
    }
  }

  return messages
}

export function processMessagesForTeleportResume(
  messages: readonly Message[],
  sessionId: string,
): Message[] {
  const resumeBanner = createUserMessage({
    content: `<system-reminder>Resumed remote session ${sessionId} locally via Teleport.</system-reminder>`,
    isMeta: true,
  })
  return [...messages, resumeBanner]
}
