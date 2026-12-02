import { URL } from 'url'
import { isEnvTruthy } from '../../utilities/env_utils.js'
import { HybridTransport } from './hybrid_transport.js'
import { SSETransport } from './sse_transport.js'
import type { Transport } from './transport.js'
import { WebSocketTransport } from './websocket_transport.js'

export function getTransportForUrl(
  url: URL,
  headers: Record<string, string> = {},
  sessionId?: string,
  refreshHeaders?: () => Record<string, string>,
): Transport {
  if (
    isEnvTruthy(process.env.COPILOT_CLI_USE_CCR_V2) ||
    isEnvTruthy(process.env.CLAUDE_CODE_USE_CCR_V2)
  ) {
    const sseUrl = new URL(url.href)
    if (sseUrl.protocol === 'wss:') {
      sseUrl.protocol = 'https:'
    } else if (sseUrl.protocol === 'ws:') {
      sseUrl.protocol = 'http:'
    }
    sseUrl.pathname =
      sseUrl.pathname.replace(/\/$/, '') + '/worker/events/stream'
    return new SSETransport(sseUrl, headers, sessionId, refreshHeaders)
  }

  if (url.protocol === 'ws:' || url.protocol === 'wss:') {
    if (
      isEnvTruthy(process.env.COPILOT_CLI_POST_FOR_SESSION_INGRESS_V2) ||
      isEnvTruthy(process.env.CLAUDE_CODE_POST_FOR_SESSION_INGRESS_V2)
    ) {
      return new HybridTransport(url, headers, sessionId, refreshHeaders)
    }
    return new WebSocketTransport(url, headers, sessionId, refreshHeaders)
  }
  throw new Error(`Unsupported protocol: ${url.protocol}`)
}
