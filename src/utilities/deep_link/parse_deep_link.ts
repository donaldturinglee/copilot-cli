import { partiallySanitizeUnicode } from '../sanitization.js'

export const DEEP_LINK_PROTOCOL = 'claude-cli'
export const MAX_DEEP_LINK_QUERY_LENGTH = 5000
export const MAX_DEEP_LINK_CWD_LENGTH = 4096

const REPO_SLUG_PATTERN = /^[\w.-]+\/[\w.-]+$/

export type DeepLinkAction = {
  query?: string
  cwd?: string
  repo?: string
}

export function containsControlChars(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) {
      return true
    }
  }
  return false
}

/**
 * Parses and strictly validates `claude-cli://open` deep-link URIs, rejecting
 * ASCII control characters (`0x00-0x1F`, `0x7F`), relative `cwd` paths, path-traversal
 * `repo` slugs, and oversized queries before any shell/process launch.
 */
export function parseDeepLink(uri: string): DeepLinkAction {
  if (containsControlChars(uri)) {
    throw new Error('Deep link URI contains disallowed control characters')
  }

  const normalized = uri.startsWith(`${DEEP_LINK_PROTOCOL}://`)
    ? uri
    : uri.startsWith(`${DEEP_LINK_PROTOCOL}:`)
      ? uri.replace(`${DEEP_LINK_PROTOCOL}:`, `${DEEP_LINK_PROTOCOL}://`)
      : null

  if (!normalized) {
    throw new Error(
      `Invalid deep link: expected ${DEEP_LINK_PROTOCOL}:// scheme, got "${uri}"`,
    )
  }

  let url: URL
  try {
    url = new URL(normalized)
  } catch {
    throw new Error(`Invalid deep link URL: "${uri}"`)
  }

  if (url.hostname !== 'open') {
    throw new Error(`Unknown deep link action: "${url.hostname}"`)
  }

  const cwd = url.searchParams.get('cwd') ?? undefined
  const repo = url.searchParams.get('repo') ?? undefined
  const rawQuery = url.searchParams.get('q')

  if (cwd !== undefined) {
    if (!cwd.startsWith('/') && !/^[a-zA-Z]:[/\\]/.test(cwd)) {
      throw new Error(
        `Invalid cwd in deep link: must be an absolute path, got "${cwd}"`,
      )
    }
    if (containsControlChars(cwd)) {
      throw new Error('Deep link cwd contains disallowed control characters')
    }
    if (cwd.length > MAX_DEEP_LINK_CWD_LENGTH) {
      throw new Error(
        `Deep link cwd exceeds ${MAX_DEEP_LINK_CWD_LENGTH} characters`,
      )
    }
  }

  if (repo !== undefined && !REPO_SLUG_PATTERN.test(repo)) {
    throw new Error(
      `Invalid repo in deep link: expected "owner/repo", got "${repo}"`,
    )
  }

  let query: string | undefined
  if (rawQuery !== null && rawQuery.trim().length > 0) {
    // Reject raw control chars BEFORE trimming so leading/trailing \n or \x00 cannot slip through
    if (containsControlChars(rawQuery)) {
      throw new Error('Deep link query contains disallowed control characters')
    }
    const sanitized = partiallySanitizeUnicode(rawQuery.trim())
    if (containsControlChars(sanitized)) {
      throw new Error('Deep link query contains disallowed control characters')
    }
    if (sanitized.length > MAX_DEEP_LINK_QUERY_LENGTH) {
      throw new Error(
        `Deep link query exceeds ${MAX_DEEP_LINK_QUERY_LENGTH} characters`,
      )
    }
    query = sanitized
  }

  return {
    ...(query !== undefined ? { query } : {}),
    ...(cwd !== undefined ? { cwd } : {}),
    ...(repo !== undefined ? { repo } : {}),
  }
}
