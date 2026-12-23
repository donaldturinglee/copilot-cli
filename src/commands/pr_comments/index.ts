import type { ContentBlockParam } from '@anthropic-ai/sdk/resources/index.mjs'
import type { Command } from '../../types/command.js'
import type { ToolUseContext } from '../../types/forward.js'
import { getCwd } from '../../utilities/cwd.js'
import {
  detectCurrentRepository,
  parseGitHubRepository,
} from '../../utilities/detect_repository.js'
import { execFileNoThrowWithCwd } from '../../utilities/exec_file_no_throw.js'
import { safeParseJson } from '../../utilities/json.js'

export type PrCommentsExecFn = (
  cmd: string,
  args: string[],
) => Promise<{ stdout: string; stderr: string; exitCode: number }>

export type PrIssueComment = {
  author: string
  body: string
  createdAt?: string
}

export type PrReviewComment = {
  author: string
  body: string
  path: string
  line?: number
  diffHunk?: string
}

export type GithubPrCommentsResult = {
  prNumber: number
  title: string
  url?: string
  issueComments: PrIssueComment[]
  reviewComments: PrReviewComment[]
}

export type FetchGithubPrCommentsOptions = {
  prNumber?: number | string
  repo?: string
  cwd?: string
  execFn?: PrCommentsExecFn
}

function createDefaultExecFn(cwd: string): PrCommentsExecFn {
  return async (cmd: string, args: string[]) => {
    const res = await execFileNoThrowWithCwd(cmd, args, {
      cwd,
      timeout: 15_000,
    })
    return {
      stdout: res.stdout,
      stderr: res.stderr,
      exitCode: res.code,
    }
  }
}

function extractRepoFromPrUrl(url: string | undefined): string | null {
  if (!url) return null
  const match = url.match(/github\.com\/([^/]+\/[^/]+)\/pull\/\d+/)
  return match?.[1] ?? null
}

function extractAuthorLogin(entry: Record<string, unknown>): string {
  const authorVal = entry['author']
  if (typeof authorVal === 'string' && authorVal.trim()) {
    return authorVal.trim()
  }
  if (authorVal && typeof authorVal === 'object') {
    const login = (authorVal as Record<string, unknown>)['login']
    if (typeof login === 'string' && login.trim()) {
      return login.trim()
    }
  }
  const userVal = entry['user']
  if (userVal && typeof userVal === 'object') {
    const login = (userVal as Record<string, unknown>)['login']
    if (typeof login === 'string' && login.trim()) {
      return login.trim()
    }
  }
  return 'unknown'
}

export async function fetchGithubPrComments(
  opts?: FetchGithubPrCommentsOptions,
): Promise<GithubPrCommentsResult> {
  const cwd = opts?.cwd ?? getCwd()
  const execFn = opts?.execFn ?? createDefaultExecFn(cwd)

  const normalizedPrArg =
    opts?.prNumber !== undefined
      ? String(opts.prNumber).trim().replace(/^#/, '')
      : ''
  const explicitRepo = opts?.repo
    ? (parseGitHubRepository(opts.repo) ?? opts.repo.trim())
    : undefined

  const viewArgs: string[] = ['pr', 'view']
  if (normalizedPrArg) {
    viewArgs.push(normalizedPrArg)
  }
  if (explicitRepo) {
    viewArgs.push('--repo', explicitRepo)
  }
  viewArgs.push('--json', 'number,title,url')

  const viewRes = await execFn('gh', viewArgs)
  if (viewRes.exitCode !== 0) {
    throw new Error(
      viewRes.stderr.trim() ||
        `gh pr view failed with exit code ${viewRes.exitCode}`,
    )
  }

  const parsedView = safeParseJson(viewRes.stdout, false) as {
    number?: unknown
    title?: unknown
    url?: unknown
  } | null

  if (!parsedView || typeof parsedView !== 'object') {
    throw new Error('Failed to parse JSON output from gh pr view')
  }

  const prNumber =
    typeof parsedView.number === 'number'
      ? parsedView.number
      : Number.parseInt(normalizedPrArg, 10)
  if (!Number.isFinite(prNumber) || prNumber <= 0) {
    throw new Error('Could not determine pull request number')
  }

  const title =
    typeof parsedView.title === 'string' && parsedView.title.trim()
      ? parsedView.title.trim()
      : `PR #${prNumber}`
  const url =
    typeof parsedView.url === 'string' && parsedView.url.trim()
      ? parsedView.url.trim()
      : undefined

  let repoSlug: string | null =
    explicitRepo ?? extractRepoFromPrUrl(url) ?? null
  if (!repoSlug && !opts?.execFn) {
    repoSlug = await detectCurrentRepository()
  }
  if (!repoSlug) {
    const repoRes = await execFn('gh', [
      'repo',
      'view',
      '--json',
      'nameWithOwner',
    ])
    if (repoRes.exitCode === 0) {
      const repoJson = safeParseJson(repoRes.stdout, false) as {
        nameWithOwner?: unknown
      } | null
      if (
        repoJson &&
        typeof repoJson.nameWithOwner === 'string' &&
        repoJson.nameWithOwner.includes('/')
      ) {
        repoSlug = repoJson.nameWithOwner.trim()
      }
    }
  }
  if (!repoSlug) {
    throw new Error(
      'Could not resolve GitHub repository (owner/repo) for PR comments',
    )
  }

  const [issueRes, reviewRes] = await Promise.all([
    execFn('gh', ['api', `repos/${repoSlug}/issues/${prNumber}/comments`]),
    execFn('gh', ['api', `repos/${repoSlug}/pulls/${prNumber}/comments`]),
  ])

  if (issueRes.exitCode !== 0) {
    throw new Error(
      issueRes.stderr.trim() ||
        `Failed to fetch issue comments for PR #${prNumber}`,
    )
  }
  if (reviewRes.exitCode !== 0) {
    throw new Error(
      reviewRes.stderr.trim() ||
        `Failed to fetch review comments for PR #${prNumber}`,
    )
  }

  const rawIssues = safeParseJson(issueRes.stdout, false)
  const rawReviews = safeParseJson(reviewRes.stdout, false)

  const issueComments: PrIssueComment[] = Array.isArray(rawIssues)
    ? rawIssues
        .filter(
          (item): item is Record<string, unknown> =>
            Boolean(item) && typeof item === 'object',
        )
        .map(item => {
          const createdAtRaw = item['created_at'] ?? item['createdAt']
          const createdAt =
            typeof createdAtRaw === 'string' && createdAtRaw.trim()
              ? createdAtRaw.trim()
              : undefined
          return {
            author: extractAuthorLogin(item),
            body: typeof item['body'] === 'string' ? item['body'] : '',
            ...(createdAt ? { createdAt } : {}),
          }
        })
    : []

  const reviewComments: PrReviewComment[] = Array.isArray(rawReviews)
    ? rawReviews
        .filter(
          (item): item is Record<string, unknown> =>
            Boolean(item) && typeof item === 'object',
        )
        .map(item => {
          const rawLine =
            typeof item['line'] === 'number'
              ? item['line']
              : typeof item['original_line'] === 'number'
                ? item['original_line']
                : typeof item['position'] === 'number'
                  ? item['position']
                  : undefined
          const rawDiffHunk = item['diff_hunk'] ?? item['diffHunk']
          const diffHunk =
            typeof rawDiffHunk === 'string' && rawDiffHunk.trim()
              ? rawDiffHunk
              : undefined
          return {
            author: extractAuthorLogin(item),
            body: typeof item['body'] === 'string' ? item['body'] : '',
            path: typeof item['path'] === 'string' ? item['path'] : '',
            ...(rawLine !== undefined ? { line: rawLine } : {}),
            ...(diffHunk ? { diffHunk } : {}),
          }
        })
    : []

  return {
    prNumber,
    title,
    ...(url ? { url } : {}),
    issueComments,
    reviewComments,
  }
}

export function formatPrCommentsMarkdown(data: GithubPrCommentsResult): string {
  const lines: string[] = [
    `## Pull Request #${data.prNumber}: ${data.title}`,
  ]
  if (data.url) {
    lines.push(`URL: ${data.url}`)
  }
  lines.push('')

  if (data.issueComments.length === 0 && data.reviewComments.length === 0) {
    lines.push('No comments found on this pull request.')
    return lines.join('\n')
  }

  if (data.issueComments.length > 0) {
    lines.push(`### General PR Comments (${data.issueComments.length})`, '')
    for (const comment of data.issueComments) {
      const ts = comment.createdAt ? ` (${comment.createdAt})` : ''
      const quoted = comment.body
        .trim()
        .split('\n')
        .map(l => `  > ${l}`)
        .join('\n')
      lines.push(`- **@${comment.author}**${ts}:`, quoted, '')
    }
  }

  if (data.reviewComments.length > 0) {
    lines.push(`### Inline Review Comments (${data.reviewComments.length})`, '')
    for (const comment of data.reviewComments) {
      const location =
        comment.line !== undefined
          ? `${comment.path}:${comment.line}`
          : comment.path
      lines.push(`- **@${comment.author}** on \`${location}\`:`)
      if (comment.diffHunk) {
        lines.push('  ```diff')
        for (const diffLine of comment.diffHunk.split('\n')) {
          lines.push(`  ${diffLine}`)
        }
        lines.push('  ```')
      }
      const quoted = comment.body
        .trim()
        .split('\n')
        .map(l => `  > ${l}`)
        .join('\n')
      lines.push(quoted, '')
    }
  }

  return lines.join('\n').trimEnd()
}

export function parsePrCommentsCommandArgs(rawArgs: string): {
  prNumber?: string
  repo?: string
  extraNotes: string
} {
  const tokens = rawArgs.trim().split(/\s+/).filter(Boolean)
  let prNumber: string | undefined
  let repo: string | undefined
  const remaining: string[] = []

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]!
    if (tok === '--repo' || tok === '-R') {
      const next = tokens[i + 1]
      if (next) {
        repo = next
        i++
        continue
      }
    } else if (tok.startsWith('--repo=')) {
      repo = tok.slice('--repo='.length)
      continue
    } else if (!prNumber && /^#?\d+$/.test(tok)) {
      prNumber = tok.replace(/^#/, '')
      continue
    }
    remaining.push(tok)
  }

  return {
    ...(prNumber ? { prNumber } : {}),
    ...(repo ? { repo } : {}),
    extraNotes: remaining.join(' '),
  }
}

let prCommentsExecOverrideForTests: PrCommentsExecFn | undefined

export function setPrCommentsExecOverrideForTests(
  fn: PrCommentsExecFn | undefined,
): void {
  prCommentsExecOverrideForTests = fn
}

function buildFallbackPrCommentsPrompt(
  parsed: { prNumber?: string; repo?: string; extraNotes: string },
  reason: string,
): string {
  const targetHint = [
    parsed.prNumber ? `PR #${parsed.prNumber}` : 'the active branch PR',
    parsed.repo ? `in repository ${parsed.repo}` : '',
  ]
    .filter(Boolean)
    .join(' ')

  return [
    `Review and resolve GitHub pull request comments for ${targetHint}.`,
    '',
    `Automatic pre-fetch via \`gh\` did not complete (${reason}). Follow these steps using the shell tool:`,
    `1. Run \`gh pr view${parsed.prNumber ? ` ${parsed.prNumber}` : ''}${parsed.repo ? ` --repo ${parsed.repo}` : ''} --json number,title,url\` to identify the PR number and repository.`,
    '2. Run `gh api repos/{owner}/{repo}/issues/{number}/comments` to retrieve general PR conversation comments.',
    '3. Run `gh api repos/{owner}/{repo}/pulls/{number}/comments` to retrieve inline code review comments (`path`, `line`, `diff_hunk`, `body`).',
    '4. Group comments by file/thread, read the referenced files in the workspace, summarize actionable feedback, and help address each unresolved comment.',
    ...(parsed.extraNotes
      ? ['', `Additional user instructions: ${parsed.extraNotes}`]
      : []),
  ].join('\n')
}

export const prCommentsCommand: Command = {
  type: 'prompt',
  name: 'pr-comments',
  aliases: ['pr_comments'],
  description: 'Fetch and review comments from a GitHub pull request',
  argumentHint: '[pr-number] [--repo owner/repo]',
  progressMessage: 'Fetching pull request comments…',
  contentLength: 0,
  source: 'builtin',
  allowedTools: ['Bash(gh:*)', 'Read', 'Grep', 'Glob'],
  async getPromptForCommand(
    args: string,
    _context: ToolUseContext,
  ): Promise<ContentBlockParam[]> {
    const parsed = parsePrCommentsCommandArgs(args)
    try {
      const result = await fetchGithubPrComments({
        prNumber: parsed.prNumber,
        repo: parsed.repo,
        cwd: getCwd(),
        ...(prCommentsExecOverrideForTests
          ? { execFn: prCommentsExecOverrideForTests }
          : {}),
      })
      const markdown = formatPrCommentsMarkdown(result)
      const promptText = [
        'Review the following GitHub pull request comments, inspect the referenced source files and lines, and help resolve actionable feedback:',
        '',
        markdown,
        '',
        '### Instructions',
        '1. Summarize open review items grouped by priority and affected file.',
        '2. For inline review comments, inspect the current workspace code around each `path:line` and verify whether the concern still applies.',
        '3. Propose or apply concrete fixes for valid review requests and note any items needing clarification.',
        ...(parsed.extraNotes
          ? ['', `Additional user instructions: ${parsed.extraNotes}`]
          : []),
      ].join('\n')
      return [{ type: 'text', text: promptText }]
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err)
      return [
        {
          type: 'text',
          text: buildFallbackPrCommentsPrompt(parsed, reason),
        },
      ]
    }
  },
}
