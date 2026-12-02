import axios from 'axios'
import { logForDebugging } from '../utilities/debug.js'
import type { DirectConnectConfig, ServerSessionResponse } from './types.js'

export type CreateDirectConnectSessionOptions = {
  serverUrl: string
  authToken?: string
  workingDirectory?: string
  model?: string
}

export function createDirectConnectWsUrl(
  serverUrl: string,
  sessionId: string,
): string {
  const parsed = new URL(serverUrl)
  const wsProto = parsed.protocol === 'https:' ? 'wss:' : 'ws:'
  return `${wsProto}//${parsed.host}/ws/${encodeURIComponent(sessionId)}`
}

export async function createDirectConnectSession(
  options: CreateDirectConnectSessionOptions,
): Promise<{
  sessionId: string
  wsUrl: string
  config: DirectConnectConfig
}> {
  const baseUrl = options.serverUrl.replace(/\/+$/, '')
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  }
  if (options.authToken) {
    headers['Authorization'] = `Bearer ${options.authToken}`
  }

  logForDebugging(`[DirectConnect] Creating session at ${baseUrl}/sessions`)
  const response = await axios.post<ServerSessionResponse>(
    `${baseUrl}/sessions`,
    {
      work_dir: options.workingDirectory ?? process.cwd(),
      ...(options.model ? { model: options.model } : {}),
    },
    { headers, timeout: 15_000 },
  )

  const sessionId = response.data.session_id
  const wsUrl =
    response.data.ws_url || createDirectConnectWsUrl(baseUrl, sessionId)

  return {
    sessionId,
    wsUrl,
    config: {
      serverUrl: baseUrl,
      authToken: options.authToken,
      sessionId,
      wsHeaders: options.authToken
        ? { Authorization: `Bearer ${options.authToken}` }
        : undefined,
    },
  }
}
