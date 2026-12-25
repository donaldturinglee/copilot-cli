export const PRODUCT_URL = 'https://github.com/gamecrafters/copilot-cli'

export const COPILOT_WEB_BASE_URL =
  process.env.COPILOT_CLI_WEB_BASE_URL || 'http://localhost:4000'
export const CLAUDE_AI_BASE_URL = COPILOT_WEB_BASE_URL
export const CLAUDE_AI_STAGING_BASE_URL = COPILOT_WEB_BASE_URL
export const CLAUDE_AI_LOCAL_BASE_URL = 'http://localhost:4000'

let compatSessionIdTranslator: ((id: string) => string) | undefined

export function setCompatSessionIdTranslator(
  translator: ((id: string) => string) | undefined,
): void {
  compatSessionIdTranslator = translator
}

function defaultToCompatSessionId(id: string): string {
  if (!id.startsWith('cse_')) return id
  return 'session_' + id.slice('cse_'.length)
}

export function isRemoteSessionStaging(
  sessionId?: string,
  ingressUrl?: string,
): boolean {
  return (
    sessionId?.includes('_staging_') === true ||
    ingressUrl?.includes('staging') === true
  )
}

export function isRemoteSessionLocal(
  sessionId?: string,
  ingressUrl?: string,
): boolean {
  return (
    sessionId?.includes('_local_') === true ||
    ingressUrl?.includes('localhost') === true
  )
}

export function getClaudeAiBaseUrl(
  sessionId?: string,
  ingressUrl?: string,
): string {
  if (isRemoteSessionLocal(sessionId, ingressUrl)) {
    return CLAUDE_AI_LOCAL_BASE_URL
  }
  return process.env.COPILOT_CLI_WEB_BASE_URL || COPILOT_WEB_BASE_URL
}

export function getRemoteSessionUrl(
  sessionId: string,
  ingressUrl?: string,
): string {
  const compatId = (compatSessionIdTranslator ?? defaultToCompatSessionId)(
    sessionId,
  )
  const baseUrl = getClaudeAiBaseUrl(compatId, ingressUrl)
  return `${baseUrl.replace(/\/+$/, '')}/sessions/${compatId}`
}
