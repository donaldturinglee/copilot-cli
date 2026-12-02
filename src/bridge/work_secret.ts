import axios, { type AxiosInstance } from 'axios'
import { jsonParse } from '../utilities/slow_operations.js'
import { toCompatSessionId } from './session_id_compat.js'
import type { WorkSecret } from './types.js'

export function decodeWorkSecret(secret: string): WorkSecret {
  const json = Buffer.from(secret, 'base64url').toString('utf-8')
  const parsed = jsonParse(json) as Partial<WorkSecret> | null
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    parsed.version !== 1 ||
    typeof parsed.session_ingress_token !== 'string' ||
    !parsed.session_ingress_token
  ) {
    throw new Error(
      `Invalid work secret: version=${String(parsed?.version ?? 'unknown')}`,
    )
  }
  return parsed as WorkSecret
}

export function encodeWorkSecret(secret: WorkSecret): string {
  return Buffer.from(JSON.stringify(secret), 'utf-8').toString('base64url')
}

export function buildSdkUrl(apiBaseUrl: string, sessionId: string): string {
  const url = new URL(apiBaseUrl)
  const wsProtocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  const isLocal = url.hostname === 'localhost' || url.hostname === '127.0.0.1'
  const version = isLocal ? 'v2' : 'v1'
  return `${wsProtocol}//${url.host}/${version}/session_ingress/ws/${sessionId}`
}

export function buildCCRv2SdkUrl(apiBaseUrl: string, sessionId: string): string {
  const base = apiBaseUrl.replace(/\/+$/, '')
  return `${base}/v1/code/sessions/${encodeURIComponent(sessionId)}`
}

export function sameSessionId(a: string, b: string): boolean {
  if (a === b) return true
  return toCompatSessionId(a) === toCompatSessionId(b)
}

export async function registerWorker(
  sessionUrl: string,
  ingressToken: string,
  httpClient: AxiosInstance = axios,
): Promise<number> {
  const url = `${sessionUrl.replace(/\/+$/, '')}/worker/register`
  const response = await httpClient.post<{ worker_epoch?: number | string }>(
    url,
    {},
    {
      headers: {
        Authorization: `Bearer ${ingressToken}`,
        'Content-Type': 'application/json',
        'anthropic-version': '2023-06-01',
      },
      timeout: 15_000,
      validateStatus: status => status < 500,
    },
  )
  if (response.status !== 200) {
    throw new Error(`Worker registration failed with HTTP ${response.status}`)
  }
  const raw = response.data?.worker_epoch
  const epoch = typeof raw === 'string' ? Number(raw) : raw
  if (
    typeof epoch !== 'number' ||
    !Number.isFinite(epoch) ||
    !Number.isSafeInteger(epoch)
  ) {
    throw new Error(`Invalid worker_epoch in registration response: ${String(raw)}`)
  }
  return epoch
}

export function extractBaseUrl(ingressUrl: string): string {
  const match = ingressUrl.match(/^(https?:\/\/[^/]+)/)
  if (!match?.[1]) {
    throw new Error(`Cannot extract base URL from ingress URL: ${ingressUrl}`)
  }
  return match[1]
}
