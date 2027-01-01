import { existsSync, readFileSync, statSync } from 'fs'
import { homedir } from 'os'
import { dirname, isAbsolute, join, resolve } from 'path'
import { getSessionId } from '../bootstrap/state.js'
import { stringWidth } from '../ink/string_width.js'
import type { LogOption } from '../types/logs.js'
import { getCwd } from './cwd.js'
import {
  type ApiProvider,
  isLocalProvider,
  parseProviderModelSpec,
  resolveProviderForModel,
} from './model/providers.js'
import { loadMessageLogs } from './session_storage.js'
import { getInitialSettings } from './settings/settings.js'

const MAX_LEFT_WIDTH = 50
const MAX_USERNAME_LENGTH = 20
const BORDER_PADDING = 4
const DIVIDER_WIDTH = 1
const CONTENT_PADDING = 2

export type LayoutMode = 'horizontal' | 'compact'

export type LayoutDimensions = {
  leftWidth: number
  rightWidth: number
  totalWidth: number
}

export type LogoHeaderInfo = {
  version: string
  modelLabel: string
  provider: ApiProvider
  providerBadge: string
  isLocalProvider: boolean
  gitBranch: string | null
  cwdDisplay: string
  modeLabel: string
  tips: string[]
}

const PROVIDER_DISPLAY_NAMES: Record<ApiProvider, string> = {
  anthropic: 'Anthropic API',
  openai: 'OpenAI API',
  gemini: 'Google Gemini',
  openrouter: 'OpenRouter',
  ollama: 'Ollama (Local)',
  lmstudio: 'LM Studio (Local)',
  vllm: 'vLLM (Local)',
  local: 'Local Endpoint',
}

const PROVIDER_SHORT_LABELS: Record<ApiProvider, string> = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  gemini: 'Gemini',
  openrouter: 'OpenRouter',
  ollama: 'Ollama',
  lmstudio: 'LM Studio',
  vllm: 'vLLM',
  local: 'Local',
}

export function getProviderDisplayName(provider: ApiProvider): string {
  return PROVIDER_DISPLAY_NAMES[provider] ?? provider
}

export function formatProviderBadge(
  provider: ApiProvider,
  compact = false,
): { badge: string; isLocal: boolean; shortName: string } {
  const shortName = PROVIDER_SHORT_LABELS[provider] ?? provider
  const local = isLocalProvider(provider)
  if (!local) {
    return { badge: `[${shortName}]`, isLocal: false, shortName }
  }
  if (provider === 'local') {
    return {
      badge: compact ? '[Local $0]' : '[Local · $0]',
      isLocal: true,
      shortName,
    }
  }
  return {
    badge: compact ? `[${shortName} $0]` : `[${shortName} · Local $0]`,
    isLocal: true,
    shortName,
  }
}

export function readGitBranchFast(startDir: string): string | null {
  try {
    let current = resolve(startDir)
    let dotGit: string | null = null
    while (true) {
      const candidate = join(current, '.git')
      if (existsSync(candidate)) {
        dotGit = candidate
        break
      }
      const parent = resolve(current, '..')
      if (parent === current) break
      current = parent
    }
    if (!dotGit) return null

    let gitDir = dotGit
    const st = statSync(dotGit)
    if (st.isFile()) {
      const ptr = readFileSync(dotGit, 'utf8').trim()
      const match = ptr.match(/^gitdir:\s*(.+)$/)
      if (!match?.[1]) return null
      gitDir = isAbsolute(match[1].trim())
        ? match[1].trim()
        : resolve(dirname(dotGit), match[1].trim())
    }

    const headPath = join(gitDir, 'HEAD')
    if (!existsSync(headPath)) return null
    const headRaw = readFileSync(headPath, 'utf8').trim()
    if (headRaw.startsWith('ref:')) {
      const ref = headRaw.slice(4).trim()
      return ref.startsWith('refs/heads/')
        ? ref.slice('refs/heads/'.length)
        : ref
    }
    return /^[0-9a-f]{7,64}$/i.test(headRaw) ? headRaw.slice(0, 7) : null
  } catch {
    return null
  }
}

export function shortenHomePath(pathStr: string): string {
  const home = homedir()
  if (home && pathStr.startsWith(home)) {
    return '~' + pathStr.slice(home.length)
  }
  return pathStr
}

export function truncateToWidthNoEllipsis(
  str: string,
  maxCols: number,
): string {
  if (maxCols <= 0) return ''
  if (stringWidth(str) <= maxCols) return str
  let out = ''
  let used = 0
  for (const ch of str) {
    const w = stringWidth(ch)
    if (used + w > maxCols) break
    out += ch
    used += w
  }
  return out
}

export function truncateToWidth(str: string, maxCols: number): string {
  if (maxCols <= 0) return ''
  if (stringWidth(str) <= maxCols) return str
  if (maxCols <= 1) return '…'
  return `${truncateToWidthNoEllipsis(str, maxCols - 1)}…`
}

export function getLayoutMode(columns: number): LayoutMode {
  return columns >= 70 ? 'horizontal' : 'compact'
}

export function calculateLayoutDimensions(
  columns: number,
  layoutMode: LayoutMode,
  optimalLeftWidth: number,
): LayoutDimensions {
  if (layoutMode === 'horizontal') {
    const rowGapTotal = 2 // <Box flexDirection="row" gap={1}> between 3 children
    const chromeOverhead = 2 + CONTENT_PADDING + DIVIDER_WIDTH + rowGapTotal
    const minRightWidth = 16
    const leftWidth = Math.min(
      optimalLeftWidth,
      Math.max(24, columns - chromeOverhead - minRightWidth),
    )
    const availableForRight = columns - chromeOverhead - leftWidth
    const rightWidth = Math.max(minRightWidth, availableForRight)
    const totalWidth = Math.min(
      columns,
      leftWidth + rightWidth + chromeOverhead,
    )
    return { leftWidth, rightWidth, totalWidth }
  }

  const totalWidth = Math.max(
    24,
    Math.min(columns - BORDER_PADDING, MAX_LEFT_WIDTH + 20),
  )
  return {
    leftWidth: totalWidth,
    rightWidth: totalWidth,
    totalWidth,
  }
}

export function calculateOptimalLeftWidth(
  welcomeMessage: string,
  truncatedCwd: string,
  modelLine: string,
): number {
  const contentWidth = Math.max(
    stringWidth(welcomeMessage),
    stringWidth(truncatedCwd),
    stringWidth(modelLine),
    20,
  )
  return Math.min(contentWidth + 4, MAX_LEFT_WIDTH)
}

export function formatWelcomeMessage(username?: string | null): string {
  const clean = username?.trim()
  if (!clean || clean.length > MAX_USERNAME_LENGTH) {
    return 'Welcome to Copilot CLI!'
  }
  return `Welcome back ${clean}!`
}

export function truncatePath(pathStr: string, maxLength: number): string {
  const display = shortenHomePath(pathStr)
  if (stringWidth(display) <= maxLength) return display

  const separator = '/'
  const ellipsis = '…'
  const parts = display.split(separator)
  const first = parts[0] || ''
  const last = parts[parts.length - 1] || ''
  const firstWidth = stringWidth(first)
  const lastWidth = stringWidth(last)

  if (parts.length === 1) {
    return truncateToWidth(display, maxLength)
  }
  if (first === '' && 2 + lastWidth >= maxLength) {
    return `${separator}${truncateToWidth(last, Math.max(1, maxLength - 1))}`
  }
  if (first !== '' && 3 + lastWidth >= maxLength) {
    return `${ellipsis}${separator}${truncateToWidth(last, Math.max(1, maxLength - 2))}`
  }
  if (parts.length === 2) {
    const avail = maxLength - 2 - lastWidth
    return `${truncateToWidthNoEllipsis(first, avail)}${ellipsis}${separator}${last}`
  }

  let available = maxLength - firstWidth - lastWidth - 3
  if (available <= 0) {
    const availFirst = Math.max(0, maxLength - lastWidth - 3)
    return `${truncateToWidthNoEllipsis(first, availFirst)}${separator}${ellipsis}${separator}${last}`
  }

  const middleParts: string[] = []
  for (let i = parts.length - 2; i > 0; i--) {
    const part = parts[i]
    if (part && stringWidth(part) + 1 <= available) {
      middleParts.unshift(part)
      available -= stringWidth(part) + 1
    } else {
      break
    }
  }

  if (middleParts.length === 0) {
    return `${first}${separator}${ellipsis}${separator}${last}`
  }
  return `${first}${separator}${ellipsis}${separator}${middleParts.join(separator)}${separator}${last}`
}

let cachedActivity: LogOption[] = []
let cachePromise: Promise<LogOption[]> | null = null

export async function getRecentActivity(): Promise<LogOption[]> {
  if (cachePromise) return cachePromise
  const currentSessionId = getSessionId()
  cachePromise = loadMessageLogs()
    .then(logs => {
      cachedActivity = logs
        .filter(log => {
          if ((log as { isSidechain?: boolean }).isSidechain) return false
          if (log.sessionId === currentSessionId) return false
          const hasSummary = log.summary && log.summary !== 'No prompt'
          const hasFirstPrompt =
            log.firstPrompt && log.firstPrompt !== 'No prompt'
          return Boolean(hasSummary || hasFirstPrompt)
        })
        .slice(0, 3)
      return cachedActivity
    })
    .catch(() => {
      cachedActivity = []
      return cachedActivity
    })
  return cachePromise
}

export function getRecentActivitySync(): LogOption[] {
  return cachedActivity
}

export function getLogoDisplayData(options?: {
  version?: string
  model?: string | null
  cwd?: string
}): {
  version: string
  cwd: string
  modelDisplayName: string
  provider: ApiProvider
  providerLabel: string
  agentName: string | undefined
} {
  const macroVersion =
    (globalThis as unknown as { MACRO?: { VERSION?: string } }).MACRO
      ?.VERSION ?? '0.1.0'
  const version = options?.version ?? macroVersion
  const cwd = shortenHomePath(options?.cwd ?? getCwd())
  const rawModel = options?.model ?? 'claude-sonnet-4-6'
  const resolved = resolveProviderForModel(rawModel)
  const bareModel = parseProviderModelSpec(rawModel).modelId || rawModel
  const providerLabel = getProviderDisplayName(resolved.provider)
  const settings = getInitialSettings() as { agent?: string } | undefined

  return {
    version,
    cwd,
    modelDisplayName: bareModel,
    provider: resolved.provider,
    providerLabel,
    agentName: settings?.agent,
  }
}

export function formatModelAndBilling(
  modelName: string,
  billingOrProvider: string,
  availableWidth: number,
): {
  shouldSplit: boolean
  truncatedModel: string
  truncatedBilling: string
} {
  const separator = ' · '
  const combinedWidth =
    stringWidth(modelName) + separator.length + stringWidth(billingOrProvider)
  const shouldSplit = combinedWidth > availableWidth

  if (shouldSplit) {
    return {
      shouldSplit: true,
      truncatedModel: truncateToWidth(modelName, availableWidth),
      truncatedBilling: truncateToWidth(billingOrProvider, availableWidth),
    }
  }
  return {
    shouldSplit: false,
    truncatedModel: truncateToWidth(
      modelName,
      Math.max(
        availableWidth - stringWidth(billingOrProvider) - separator.length,
        10,
      ),
    ),
    truncatedBilling: billingOrProvider,
  }
}

export function getLogoTips(isNewUser: boolean): string[] {
  if (isNewUser) {
    return [
      'Type /help for available commands',
      'Use @filename to reference project files',
      'Prefix with ! to run a shell command directly',
      'Press Shift+Tab to cycle permission modes',
    ]
  }
  return [
    'Use /diff to inspect workspace changes',
    'Press Ctrl+R to search prompt history',
    'Press Ctrl+O to toggle full transcript view',
  ]
}

export function buildLogoHeaderInfo(options: {
  version?: string
  model?: string | null
  provider?: ApiProvider
  gitBranch?: string | null
  cwd: string
  permissionMode?: string
  isNewUser?: boolean
}): LogoHeaderInfo {
  const data = getLogoDisplayData({
    version: options.version,
    model: options.model,
    cwd: options.cwd,
  })
  const provider = options.provider ?? data.provider
  const { badge, isLocal } = formatProviderBadge(provider, false)
  const gitBranch =
    options.gitBranch !== undefined
      ? options.gitBranch
      : readGitBranchFast(options.cwd)
  return {
    version: data.version,
    modelLabel: options.model ?? 'default',
    provider,
    providerBadge: badge,
    isLocalProvider: isLocal,
    gitBranch,
    cwdDisplay: data.cwd,
    modeLabel: options.permissionMode ?? 'default',
    tips: getLogoTips(Boolean(options.isNewUser)),
  }
}
