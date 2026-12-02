import { getCwd } from './cwd.js'
import { execFileNoThrowWithCwd } from './exec_file_no_throw.js'
import { safeParseJson } from './json.js'

export type PrStatusState = 'OPEN' | 'MERGED' | 'CLOSED' | 'DRAFT'

export type GhPrStatusInfo = {
  number: number
  url: string
  title: string
  state: PrStatusState
  reviewDecision?: string | null
  checksState?: 'SUCCESS' | 'FAILURE' | 'PENDING' | null
}

export async function fetchCurrentBranchPrStatus(
  cwd: string = getCwd(),
): Promise<GhPrStatusInfo | null> {
  const res = await execFileNoThrowWithCwd(
    'gh',
    [
      'pr',
      'view',
      '--json',
      'number,url,title,state,isDraft,reviewDecision,statusCheckRollup',
    ],
    { cwd, timeout: 5_000 },
  )
  if (res.code !== 0 || !res.stdout.trim()) {
    return null
  }
  const parsed = safeParseJson(res.stdout, false) as {
    number?: unknown
    url?: unknown
    title?: unknown
    state?: unknown
    isDraft?: unknown
    reviewDecision?: unknown
    statusCheckRollup?: Array<{ state?: string; conclusion?: string }>
  } | null

  if (
    !parsed ||
    typeof parsed.number !== 'number' ||
    typeof parsed.url !== 'string'
  ) {
    return null
  }

  const rawState = String(parsed.state ?? 'OPEN').toUpperCase()
  const state: PrStatusState =
    parsed.isDraft === true
      ? 'DRAFT'
      : rawState === 'MERGED' || rawState === 'CLOSED'
        ? rawState
        : 'OPEN'

  let checksState: GhPrStatusInfo['checksState'] = null
  if (Array.isArray(parsed.statusCheckRollup) && parsed.statusCheckRollup.length > 0) {
    const hasFail = parsed.statusCheckRollup.some(
      c => c.conclusion === 'FAILURE' || c.state === 'FAILURE',
    )
    const hasPending = parsed.statusCheckRollup.some(
      c => c.state === 'PENDING' || c.state === 'IN_PROGRESS',
    )
    checksState = hasFail ? 'FAILURE' : hasPending ? 'PENDING' : 'SUCCESS'
  }

  return {
    number: parsed.number,
    url: parsed.url,
    title: typeof parsed.title === 'string' ? parsed.title : '',
    state,
    reviewDecision:
      typeof parsed.reviewDecision === 'string' ? parsed.reviewDecision : null,
    checksState,
  }
}
