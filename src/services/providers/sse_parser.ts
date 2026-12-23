/**
 * Universal WHATWG Server-Sent Events (SSE) stream parser and Anthropic-compatible
 * HTTP / abort error normalizers so `withRetry` handles 429, 5xx, Retry-After,
 * 404 streaming fallback, and user aborts identically across all vendors.
 */

import {
  APIConnectionTimeoutError,
  APIError,
  APIUserAbortError,
} from '@anthropic-ai/sdk'
import type { ProviderTransportOptions } from './types.js'

export interface SseEvent {
  event?: string
  data: string
}

function extractLines(
  buffer: string,
  isFinal: boolean,
): { lines: string[]; remainder: string } {
  const lines: string[] = []
  let lineStart = 0

  for (let i = 0; i < buffer.length; i++) {
    const ch = buffer[i]
    if (ch === '\n') {
      lines.push(buffer.slice(lineStart, i))
      lineStart = i + 1
    } else if (ch === '\r') {
      if (i + 1 < buffer.length) {
        lines.push(buffer.slice(lineStart, i))
        if (buffer[i + 1] === '\n') {
          i++
        }
        lineStart = i + 1
      } else if (isFinal) {
        lines.push(buffer.slice(lineStart, i))
        lineStart = i + 1
      } else {
        // Wait for next chunk in case `\r\n` was split across chunk boundaries
        break
      }
    }
  }

  if (isFinal && lineStart < buffer.length) {
    lines.push(buffer.slice(lineStart))
    lineStart = buffer.length
  }

  return {
    lines,
    remainder: buffer.slice(lineStart),
  }
}

/**
 * Parses an HTTP response `ReadableStream<Uint8Array>` as UTF-8 Server-Sent Events:
 * - Buffers partial lines and multi-byte UTF-8 sequences across arbitrary chunk splits.
 * - Supports `\r\n`, `\n`, and `\r` line endings.
 * - Combines multi-line `data:` fields with `\n` per the SSE specification.
 * - Terminates cleanly when `data: [DONE]` is encountered.
 * - Always cancels and releases the stream reader in `finally`.
 */
export async function* parseSseStream(
  body: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
): AsyncGenerator<SseEvent, void> {
  if (signal?.aborted) {
    normalizeProviderAbortError(signal.reason, signal)
  }

  const reader = body.getReader()
  const decoder = new TextDecoder('utf-8')
  let buffer = ''
  let currentEvent: string | undefined
  let dataLines: string[] = []

  const onAbort = (): void => {
    void reader.cancel().catch(() => {
      // Ignore cancellation errors during abort
    })
  }
  signal?.addEventListener('abort', onAbort, { once: true })

  try {
    while (true) {
      if (signal?.aborted) {
        normalizeProviderAbortError(signal.reason, signal)
      }

      let readResult: Awaited<ReturnType<typeof reader.read>>
      try {
        readResult = await reader.read()
      } catch (err) {
        return normalizeProviderAbortError(err, signal)
      }

      if (signal?.aborted) {
        normalizeProviderAbortError(signal.reason, signal)
      }

      const { value, done } = readResult
      if (value) {
        buffer += decoder.decode(value, { stream: !done })
      } else if (done) {
        buffer += decoder.decode()
      }

      const extracted = extractLines(buffer, done)
      buffer = extracted.remainder

      for (const line of extracted.lines) {
        if (line === '') {
          if (dataLines.length > 0) {
            const data = dataLines.join('\n')
            const eventName = currentEvent
            currentEvent = undefined
            dataLines = []

            if (data.trim() === '[DONE]') {
              return
            }

            yield eventName !== undefined ? { event: eventName, data } : { data }
          } else {
            currentEvent = undefined
          }
          continue
        }

        if (line.startsWith(':')) {
          // SSE comment / heartbeat line
          continue
        }

        const colonIdx = line.indexOf(':')
        const field = colonIdx === -1 ? line : line.slice(0, colonIdx)
        let fieldValue = colonIdx === -1 ? '' : line.slice(colonIdx + 1)
        if (fieldValue.startsWith(' ')) {
          fieldValue = fieldValue.slice(1)
        }

        if (field === 'event') {
          currentEvent = fieldValue
        } else if (field === 'data') {
          if (dataLines.length === 0 && fieldValue.trim() === '[DONE]') {
            return
          }
          dataLines.push(fieldValue)
        }
      }

      if (done) {
        if (dataLines.length > 0) {
          const data = dataLines.join('\n')
          const eventName = currentEvent
          currentEvent = undefined
          dataLines = []
          if (data.trim() !== '[DONE]') {
            yield eventName !== undefined ? { event: eventName, data } : { data }
          }
        }
        return
      }
    }
  } finally {
    signal?.removeEventListener('abort', onAbort)
    try {
      await reader.cancel()
    } catch {
      // Ignore reader cancel errors during cleanup
    }
    try {
      reader.releaseLock()
    } catch {
      // Ignore lock release errors
    }
  }
}

function extractErrorMessageFromJson(parsed: unknown): string | undefined {
  if (!parsed || typeof parsed !== 'object') {
    return undefined
  }
  if (Array.isArray(parsed)) {
    for (const item of parsed) {
      const nested = extractErrorMessageFromJson(item)
      if (nested) {
        return nested
      }
    }
    return undefined
  }

  const record = parsed as Record<string, unknown>
  if (typeof record.error === 'string' && record.error.trim().length > 0) {
    return record.error.trim()
  }
  if (record.error && typeof record.error === 'object') {
    const errObj = record.error as Record<string, unknown>
    if (typeof errObj.message === 'string' && errObj.message.trim().length > 0) {
      return errObj.message.trim()
    }
  }
  if (typeof record.message === 'string' && record.message.trim().length > 0) {
    return record.message.trim()
  }
  if (typeof record.detail === 'string' && record.detail.trim().length > 0) {
    return record.detail.trim()
  }
  return undefined
}

/**
 * Reads an HTTP error response body (JSON or plain text), extracts a concise
 * human-readable message, and throws an `@anthropic-ai/sdk` `APIError` subclass
 * via `APIError.generate(...)` preserving HTTP status and response headers
 * (including `Retry-After` and `request-id`).
 */
export async function throwProviderHttpError(
  response: Response,
  providerName: string,
): Promise<never> {
  let rawText = ''
  try {
    rawText = await response.text()
  } catch {
    rawText = ''
  }

  let parsedValue: unknown
  let parsedObj: Record<string, unknown> | undefined
  const trimmed = rawText.trim()
  if (trimmed.length > 0) {
    try {
      parsedValue = JSON.parse(trimmed)
      if (
        parsedValue &&
        typeof parsedValue === 'object' &&
        !Array.isArray(parsedValue)
      ) {
        parsedObj = parsedValue as Record<string, unknown>
      } else if (
        Array.isArray(parsedValue) &&
        parsedValue.length > 0 &&
        parsedValue[0] &&
        typeof parsedValue[0] === 'object'
      ) {
        parsedObj = parsedValue[0] as Record<string, unknown>
      }
    } catch {
      parsedValue = undefined
    }
  }

  const extractedMsg =
    extractErrorMessageFromJson(parsedValue) ??
    (trimmed.length > 0
      ? trimmed
      : response.statusText || `HTTP ${response.status}`)
  const prefixedMsg = `[${providerName}] ${extractedMsg}`

  const errorPayload: Record<string, unknown> = parsedObj
    ? typeof parsedObj.message === 'string'
      ? { ...parsedObj, message: prefixedMsg }
      : { ...parsedObj, message: prefixedMsg }
    : { message: prefixedMsg }

  throw APIError.generate(
    response.status,
    errorPayload,
    prefixedMsg,
    response.headers ?? new Headers(),
  )
}

/**
 * Normalizes `AbortSignal` cancellations and DOM `AbortError`s into
 * `APIUserAbortError` so upstream streaming/retry loops treat user interrupts
 * identically to the Anthropic SDK.
 */
export function normalizeProviderAbortError(
  err: unknown,
  signal?: AbortSignal,
): never {
  if (err instanceof APIUserAbortError) {
    throw err
  }
  if (
    signal?.aborted ||
    (err instanceof Error && err.name === 'AbortError')
  ) {
    throw new APIUserAbortError()
  }
  throw err
}

/**
 * Executes an HTTP request honoring `opts.fetchOverride`, `opts.signal`, and
 * optional `opts.timeoutMs` connection timeout.
 */
export async function executeProviderFetch(
  url: string,
  init: RequestInit,
  opts: ProviderTransportOptions,
): Promise<Response> {
  if (opts.signal?.aborted) {
    throw new APIUserAbortError()
  }

  const fetchFn = opts.fetchOverride ?? globalThis.fetch
  const timeoutMs = opts.timeoutMs
  if (!timeoutMs || timeoutMs <= 0) {
    try {
      return await fetchFn(url, {
        ...init,
        ...(opts.signal ? { signal: opts.signal } : {}),
      })
    } catch (err) {
      return normalizeProviderAbortError(err, opts.signal)
    }
  }

  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  timer.unref?.()

  const forwardAbort = (): void => {
    controller.abort()
  }
  opts.signal?.addEventListener('abort', forwardAbort, { once: true })

  try {
    return await fetchFn(url, {
      ...init,
      signal: controller.signal,
    })
  } catch (err) {
    if (opts.signal?.aborted) {
      throw new APIUserAbortError()
    }
    if (timedOut) {
      throw new APIConnectionTimeoutError({
        message: `Request to ${opts.endpoint.provider} timed out after ${timeoutMs}ms`,
      })
    }
    return normalizeProviderAbortError(err, opts.signal)
  } finally {
    clearTimeout(timer)
    opts.signal?.removeEventListener('abort', forwardAbort)
  }
}
