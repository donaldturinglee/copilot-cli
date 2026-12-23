/**
 * Multi-vendor external web search backends (`Tavily`, `Brave Search`,
 * `Google Gemini Native Grounding`, keyless `DuckDuckGo HTML` fallback, and
 * injectable test backend) with domain allow/block filtering.
 */

import { normalizeModelStringForApi } from '../../utilities/model/model.js'
import {
  getProviderApiKey,
  getProviderBaseUrl,
  resolveProviderForModel,
} from '../../utilities/model/providers.js'

/** A single web search result hit. */
export interface WebSearchHit {
  title: string
  url: string
  snippet?: string
}

/** Input query and filtering options for multi-vendor external web search. */
export interface MultiVendorSearchQuery {
  query: string
  allowedDomains?: readonly string[]
  blockedDomains?: readonly string[]
  maxResults?: number
  model?: string
  signal?: AbortSignal
}

/** Normalized result returned by an external web search backend. */
export interface MultiVendorSearchBackendResult {
  backend: 'tavily' | 'brave' | 'gemini_grounding' | 'duckduckgo' | 'custom'
  hits: WebSearchHit[]
  synthesizedAnswer?: string
}

/** Custom injectable search backend function signature for deterministic testing. */
export type CustomWebSearchBackend = (
  params: MultiVendorSearchQuery,
) => Promise<MultiVendorSearchBackendResult>

const DEFAULT_MAX_RESULTS = 6
const DEFAULT_TAVILY_URL = 'https://api.tavily.com/search'
const DEFAULT_BRAVE_SEARCH_URL =
  'https://api.search.brave.com/res/v1/web/search'
const DEFAULT_DDG_SEARCH_URL = 'https://html.duckduckgo.com/html/'

let customBackendForTesting: CustomWebSearchBackend | null = null

/**
 * Installs or clears an injectable custom web search backend for unit tests.
 */
export function setWebSearchBackendForTesting(
  backend: CustomWebSearchBackend | null,
): void {
  customBackendForTesting = backend
}

/**
 * Returns true when an injectable test search backend is currently active.
 */
export function hasCustomWebSearchBackend(): boolean {
  return customBackendForTesting !== null
}

function normalizeDomainRule(rawDomain: string): string {
  const trimmed = rawDomain.trim().toLowerCase()
  if (!trimmed) {
    return ''
  }
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      return new URL(trimmed).hostname.toLowerCase().replace(/^\.+/, '')
    } catch {
      return ''
    }
  }
  const withoutPath = trimmed.split('/')[0] ?? ''
  const withoutPort = withoutPath.split(':')[0] ?? ''
  return withoutPort.replace(/^\.+/, '').replace(/\.+$/, '')
}

function extractHostname(rawUrl: string): string | null {
  try {
    return new URL(rawUrl).hostname.toLowerCase()
  } catch {
    return null
  }
}

function hostnameMatchesDomain(hostname: string, domain: string): boolean {
  return hostname === domain || hostname.endsWith(`.${domain}`)
}

/**
 * Filters search hits against case-insensitive `allowedDomains` and
 * `blockedDomains` rules (matching exact hostnames and subdomains).
 */
export function filterHitsByDomainRules(
  hits: readonly WebSearchHit[],
  allowedDomains?: readonly string[],
  blockedDomains?: readonly string[],
): WebSearchHit[] {
  const allowed = (allowedDomains ?? [])
    .map(normalizeDomainRule)
    .filter(d => d.length > 0)
  const blocked = (blockedDomains ?? [])
    .map(normalizeDomainRule)
    .filter(d => d.length > 0)

  if (allowed.length === 0 && blocked.length === 0) {
    return [...hits]
  }

  const filtered: WebSearchHit[] = []
  for (const hit of hits) {
    const hostname = extractHostname(hit.url)
    if (allowed.length > 0) {
      if (
        !hostname ||
        !allowed.some(domain => hostnameMatchesDomain(hostname, domain))
      ) {
        continue
      }
    }
    if (blocked.length > 0) {
      if (
        hostname &&
        blocked.some(domain => hostnameMatchesDomain(hostname, domain))
      ) {
        continue
      }
    }
    filtered.push(hit)
  }
  return filtered
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&quot;/gi, '"')
    .replace(/&#x27;|&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (full, hex: string) => {
      const codePoint = parseInt(hex, 16)
      return Number.isNaN(codePoint) || codePoint < 0 || codePoint > 0x10ffff
        ? full
        : String.fromCodePoint(codePoint)
    })
    .replace(/&#([0-9]+);/g, (full, dec: string) => {
      const codePoint = parseInt(dec, 10)
      return Number.isNaN(codePoint) || codePoint < 0 || codePoint > 0x10ffff
        ? full
        : String.fromCodePoint(codePoint)
    })
    .replace(/&amp;/gi, '&')
}

function cleanHtmlText(rawHtml: string): string {
  const withoutTags = rawHtml.replace(/<[^>]*>/g, '')
  return decodeHtmlEntities(withoutTags).replace(/\s+/g, ' ').trim()
}

/**
 * Unwraps DuckDuckGo redirect links (`//duckduckgo.com/l/?uddg=<encodedUrl>`)
 * into their target `http(s)` URL, or returns direct `http(s)` URLs unchanged.
 */
export function unwrapDuckDuckGoUrl(rawHref: string): string | null {
  const decodedHref = decodeHtmlEntities(rawHref.trim())
  if (!decodedHref) {
    return null
  }

  try {
    const normalizedInput = decodedHref.startsWith('//')
      ? `https:${decodedHref}`
      : decodedHref
    const parsed = new URL(normalizedInput, 'https://duckduckgo.com')
    const host = parsed.hostname.toLowerCase()
    const isDdgHost =
      host === 'duckduckgo.com' || host.endsWith('.duckduckgo.com')

    if (
      isDdgHost &&
      (parsed.pathname.startsWith('/l/') || parsed.pathname === '/l')
    ) {
      const uddg = parsed.searchParams.get('uddg')?.trim()
      if (!uddg) {
        return null
      }
      const target = new URL(uddg)
      if (target.protocol === 'http:' || target.protocol === 'https:') {
        return uddg
      }
      return null
    }

    if (isDdgHost && parsed.pathname === '/y.js') {
      return null
    }

    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return decodedHref.startsWith('//') ? normalizedInput : decodedHref
    }
    return null
  } catch {
    return null
  }
}

/**
 * Parses DuckDuckGo HTML / Lite search result pages into normalized search hits.
 */
export function parseDuckDuckGoHtml(html: string): WebSearchHit[] {
  interface AnchorMatch {
    title: string
    url: string
    startOffset: number
    endOffset: number
  }

  const anchorRegex = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi
  const anchors: AnchorMatch[] = []
  let match: RegExpExecArray | null = null

  while ((match = anchorRegex.exec(html)) !== null) {
    const attrs = match[1] ?? ''
    const innerHtml = match[2] ?? ''
    const classMatch = /\bclass\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs)
    const classAttr = classMatch ? (classMatch[1] ?? classMatch[2] ?? '') : ''
    const classTokens = classAttr.trim().split(/\s+/)
    if (
      !classTokens.includes('result__a') &&
      !classTokens.includes('result-link')
    ) {
      continue
    }

    const hrefMatch = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs)
    const rawHref = hrefMatch ? (hrefMatch[1] ?? hrefMatch[2] ?? '') : ''
    const url = unwrapDuckDuckGoUrl(rawHref)
    if (!url) {
      continue
    }

    const title = cleanHtmlText(innerHtml) || url
    anchors.push({
      title,
      url,
      startOffset: match.index,
      endOffset: match.index + match[0].length,
    })
  }

  const snippetRegex =
    /<(a|td|div|span)\b[^>]*\bclass\s*=\s*(?:"[^"]*\b(?:result__snippet|result-snippet)\b[^"]*"|'[^']*\b(?:result__snippet|result-snippet)\b[^']*')[^>]*>([\s\S]*?)<\/\1>/i

  const hits: WebSearchHit[] = []
  const seenUrls = new Set<string>()

  for (let i = 0; i < anchors.length; i++) {
    const current = anchors[i]!
    if (seenUrls.has(current.url)) {
      continue
    }
    seenUrls.add(current.url)

    const nextStart = anchors[i + 1]?.startOffset ?? html.length
    const windowHtml = html.slice(current.endOffset, nextStart)
    const snippetMatch = snippetRegex.exec(windowHtml)
    const snippet = snippetMatch ? cleanHtmlText(snippetMatch[2] ?? '') : ''

    hits.push({
      title: current.title,
      url: current.url,
      ...(snippet.length > 0 ? { snippet } : {}),
    })
  }

  return hits
}

async function searchWithTavily(
  params: MultiVendorSearchQuery,
  apiKey: string,
  maxResults: number,
): Promise<MultiVendorSearchBackendResult> {
  const url = process.env.COPILOT_CLI_TAVILY_URL?.trim() || DEFAULT_TAVILY_URL
  const payload: Record<string, unknown> = {
    api_key: apiKey,
    query: params.query,
    max_results: maxResults,
    include_answer: true,
    ...(params.allowedDomains?.length
      ? { include_domains: [...params.allowedDomains] }
      : {}),
    ...(params.blockedDomains?.length
      ? { exclude_domains: [...params.blockedDomains] }
      : {}),
  }

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(payload),
    signal: params.signal,
  })

  if (!response.ok) {
    throw new Error(`Tavily web search failed with HTTP ${response.status}`)
  }

  const data = (await response.json()) as Record<string, unknown>
  const rawResults = Array.isArray(data.results) ? data.results : []
  const rawHits: WebSearchHit[] = []

  for (const rawItem of rawResults) {
    if (!rawItem || typeof rawItem !== 'object') {
      continue
    }
    const item = rawItem as Record<string, unknown>
    if (typeof item.url !== 'string' || item.url.trim().length === 0) {
      continue
    }
    const urlStr = item.url.trim()
    const title =
      typeof item.title === 'string' && item.title.trim().length > 0
        ? item.title.trim()
        : urlStr
    const snippet =
      typeof item.content === 'string' && item.content.trim().length > 0
        ? item.content.trim()
        : undefined
    rawHits.push({
      title,
      url: urlStr,
      ...(snippet ? { snippet } : {}),
    })
  }

  const hits = filterHitsByDomainRules(
    rawHits,
    params.allowedDomains,
    params.blockedDomains,
  ).slice(0, maxResults)

  const synthesizedAnswer =
    typeof data.answer === 'string' && data.answer.trim().length > 0
      ? data.answer.trim()
      : undefined

  return {
    backend: 'tavily',
    hits,
    ...(synthesizedAnswer ? { synthesizedAnswer } : {}),
  }
}

async function searchWithBrave(
  params: MultiVendorSearchQuery,
  apiKey: string,
  maxResults: number,
): Promise<MultiVendorSearchBackendResult> {
  const baseUrl =
    process.env.COPILOT_CLI_BRAVE_SEARCH_URL?.trim() || DEFAULT_BRAVE_SEARCH_URL
  const targetUrl = new URL(baseUrl)
  targetUrl.searchParams.set('q', params.query)
  targetUrl.searchParams.set('count', String(maxResults))

  const response = await fetch(targetUrl.toString(), {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      'X-Subscription-Token': apiKey,
    },
    signal: params.signal,
  })

  if (!response.ok) {
    throw new Error(`Brave web search failed with HTTP ${response.status}`)
  }

  const data = (await response.json()) as Record<string, unknown>
  const webSection =
    data.web && typeof data.web === 'object'
      ? (data.web as Record<string, unknown>)
      : undefined
  const rawResults = Array.isArray(webSection?.results)
    ? webSection.results
    : []
  const rawHits: WebSearchHit[] = []

  for (const rawItem of rawResults) {
    if (!rawItem || typeof rawItem !== 'object') {
      continue
    }
    const item = rawItem as Record<string, unknown>
    if (typeof item.url !== 'string' || item.url.trim().length === 0) {
      continue
    }
    const urlStr = item.url.trim()
    const title =
      typeof item.title === 'string' && item.title.trim().length > 0
        ? item.title.trim()
        : urlStr
    const snippet =
      typeof item.description === 'string' && item.description.trim().length > 0
        ? item.description.trim()
        : undefined
    rawHits.push({
      title,
      url: urlStr,
      ...(snippet ? { snippet } : {}),
    })
  }

  const hits = filterHitsByDomainRules(
    rawHits,
    params.allowedDomains,
    params.blockedDomains,
  ).slice(0, maxResults)

  return {
    backend: 'brave',
    hits,
  }
}

async function searchWithGeminiGrounding(
  params: MultiVendorSearchQuery,
  apiKey: string,
  cleanModel: string,
  maxResults: number,
): Promise<MultiVendorSearchBackendResult> {
  const baseUrl = getProviderBaseUrl('gemini').replace(/\/+$/, '')
  const url = `${baseUrl}/models/${encodeURIComponent(cleanModel)}:generateContent`

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: params.query }] }],
      tools: [{ googleSearch: {} }],
    }),
    signal: params.signal,
  })

  if (!response.ok) {
    throw new Error(`Gemini grounding failed with HTTP ${response.status}`)
  }

  const data = (await response.json()) as Record<string, unknown>
  const candidates = Array.isArray(data.candidates) ? data.candidates : []
  const firstCandidate =
    candidates[0] && typeof candidates[0] === 'object'
      ? (candidates[0] as Record<string, unknown>)
      : undefined
  const content =
    firstCandidate?.content && typeof firstCandidate.content === 'object'
      ? (firstCandidate.content as Record<string, unknown>)
      : undefined
  const parts = Array.isArray(content?.parts) ? content.parts : []

  const textParts: string[] = []
  for (const rawPart of parts) {
    if (!rawPart || typeof rawPart !== 'object') {
      continue
    }
    const part = rawPart as Record<string, unknown>
    if (
      part.thought !== true &&
      typeof part.text === 'string' &&
      part.text.trim().length > 0
    ) {
      textParts.push(part.text.trim())
    }
  }
  const synthesizedAnswer =
    textParts.length > 0 ? textParts.join('\n\n') : undefined

  const groundingMetadata =
    firstCandidate?.groundingMetadata &&
    typeof firstCandidate.groundingMetadata === 'object'
      ? (firstCandidate.groundingMetadata as Record<string, unknown>)
      : undefined
  const groundingChunks = Array.isArray(groundingMetadata?.groundingChunks)
    ? groundingMetadata.groundingChunks
    : []

  const rawHits: WebSearchHit[] = []
  const seenUrls = new Set<string>()
  for (const rawChunk of groundingChunks) {
    if (!rawChunk || typeof rawChunk !== 'object') {
      continue
    }
    const chunk = rawChunk as Record<string, unknown>
    const web =
      chunk.web && typeof chunk.web === 'object'
        ? (chunk.web as Record<string, unknown>)
        : undefined
    const uri = typeof web?.uri === 'string' ? web.uri.trim() : ''
    if (!uri || seenUrls.has(uri)) {
      continue
    }
    seenUrls.add(uri)
    const title =
      typeof web?.title === 'string' && web.title.trim().length > 0
        ? web.title.trim()
        : uri
    rawHits.push({ title, url: uri })
  }

  const hits = filterHitsByDomainRules(
    rawHits,
    params.allowedDomains,
    params.blockedDomains,
  ).slice(0, maxResults)

  return {
    backend: 'gemini_grounding',
    hits,
    ...(synthesizedAnswer ? { synthesizedAnswer } : {}),
  }
}

async function searchWithDuckDuckGoHtml(
  params: MultiVendorSearchQuery,
  maxResults: number,
): Promise<MultiVendorSearchBackendResult> {
  const baseUrl =
    process.env.COPILOT_CLI_DDG_SEARCH_URL?.trim() || DEFAULT_DDG_SEARCH_URL
  const targetUrl = new URL(baseUrl)
  targetUrl.searchParams.set('q', params.query)

  const response = await fetch(targetUrl.toString(), {
    method: 'GET',
    headers: {
      Accept: 'text/html,application/xhtml+xml',
      'User-Agent': 'Mozilla/5.0 (compatible; CopilotCLI/1.0)',
    },
    signal: params.signal,
  })

  if (!response.ok) {
    throw new Error(
      `DuckDuckGo HTML search failed with HTTP ${response.status}`,
    )
  }

  const html = await response.text()
  const parsedHits = parseDuckDuckGoHtml(html)
  const hits = filterHitsByDomainRules(
    parsedHits,
    params.allowedDomains,
    params.blockedDomains,
  ).slice(0, maxResults)

  return {
    backend: 'duckduckgo',
    hits,
  }
}

/**
 * Executes an external web search using the highest-priority configured backend:
 * 1. Injectable test backend (`setWebSearchBackendForTesting`)
 * 2. Tavily REST (`TAVILY_API_KEY`)
 * 3. Brave Search REST (`BRAVE_SEARCH_API_KEY`)
 * 4. Google Gemini Native Grounding (`googleSearch` tool when active model is Gemini)
 * 5. Keyless DuckDuckGo HTML search fallback
 */
export async function executeExternalWebSearch(
  params: MultiVendorSearchQuery,
): Promise<MultiVendorSearchBackendResult> {
  const maxResults = params.maxResults ?? DEFAULT_MAX_RESULTS

  if (customBackendForTesting !== null) {
    const customRes = await customBackendForTesting(params)
    return {
      ...customRes,
      hits: filterHitsByDomainRules(
        customRes.hits,
        params.allowedDomains,
        params.blockedDomains,
      ).slice(0, maxResults),
    }
  }

  const tavilyApiKey = process.env.TAVILY_API_KEY?.trim()
  if (tavilyApiKey) {
    return searchWithTavily(params, tavilyApiKey, maxResults)
  }

  const braveApiKey = process.env.BRAVE_SEARCH_API_KEY?.trim()
  if (braveApiKey) {
    return searchWithBrave(params, braveApiKey, maxResults)
  }

  const resolved = resolveProviderForModel(params.model)
  const geminiApiKey = getProviderApiKey('gemini')
  if (
    resolved.provider === 'gemini' &&
    geminiApiKey &&
    process.env.COPILOT_CLI_DISABLE_GEMINI_GROUNDING !== '1'
  ) {
    const rawModelId = params.model
      ? normalizeModelStringForApi(params.model)
      : resolved.modelId
    const cleanModel =
      rawModelId.replace(/^models\//, '').trim() || 'gemini-2.5-flash'
    try {
      return await searchWithGeminiGrounding(
        params,
        geminiApiKey,
        cleanModel,
        maxResults,
      )
    } catch (err) {
      if (params.signal?.aborted) {
        throw err
      }
      // Fall through gracefully to keyless DuckDuckGo HTML search
    }
  }

  return searchWithDuckDuckGoHtml(params, maxResults)
}
