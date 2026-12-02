import axios from 'axios'

/**
 * Redacts sensitive query parameters and path tokens before debug logging.
 */
export function redactSensitiveUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl)
    for (const key of ['token', 'access_token', 'secret', 'key', 'signature']) {
      if (parsed.searchParams.has(key)) {
        parsed.searchParams.set(key, '[REDACTED]')
      }
    }
    return parsed.toString()
  } catch {
    return rawUrl.replace(/([?&](?:token|secret|key)=)[^&]+/gi, '$1[REDACTED]')
  }
}

export function elapsed(startTimeMs: number): string {
  const ms = Math.max(0, Date.now() - startTimeMs)
  if (ms < 1000) return `${ms}ms`
  return `${(ms / 1000).toFixed(1)}s`
}

export function truncateId(id: string, maxLen = 16): string {
  if (id.length <= maxLen) return id
  return `${id.slice(0, maxLen)}…`
}

export function extractBridgeErrorDetail(err: unknown): {
  status?: number
  errorType?: string
  message: string
} {
  if (axios.isAxiosError(err)) {
    const status = err.response?.status
    const body = err.response?.data as
      | { error?: { type?: string; message?: string }; message?: string }
      | undefined
    const errorType = body?.error?.type
    const serverMessage = body?.error?.message ?? body?.message
    return {
      status,
      errorType,
      message: serverMessage
        ? `${serverMessage}${status ? ` (HTTP ${status})` : ''}`
        : err.message,
    }
  }
  if (err instanceof Error) {
    return { message: err.message }
  }
  return { message: String(err) }
}
