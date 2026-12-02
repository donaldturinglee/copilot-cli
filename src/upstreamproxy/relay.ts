import { timingSafeEqual } from 'crypto'
import * as http from 'http'
import type { Duplex } from 'stream'
import WebSocket from 'ws'
import { logForDebugging } from '../utilities/debug.js'

const CRLFCRLF = Buffer.from('\r\n\r\n')
const DIAL_TIMEOUT_MS = 30_000
const MAX_RESP_HEADER_BYTES = 64 * 1024
const TARGET_RE =
  /^([a-zA-Z0-9._-]+|\[[0-9a-fA-F:]+\]):([1-9][0-9]{0,3}|[1-5][0-9]{4}|6[0-4][0-9]{3}|65[0-4][0-9]{2}|655[0-2][0-9]|6553[0-5])$/

export type RelayOptions = {
  wsUrl: string
  getUpstreamHeaders: () => Record<string, string>
  localToken: string
  tlsVerify?: boolean
}

export function chunkToBuffer(data: WebSocket.RawData): Buffer {
  if (Buffer.isBuffer(data)) return data
  if (data instanceof ArrayBuffer) return Buffer.from(data)
  if (Array.isArray(data)) return Buffer.concat(data)
  return Buffer.from(data as ArrayBufferLike)
}

export function findHeaderEnd(buf: Buffer): number {
  return buf.indexOf(CRLFCRLF)
}

export function parseStatusCode(headerBuf: Buffer): number {
  const firstLineEnd = headerBuf.indexOf('\r\n')
  const line = headerBuf
    .subarray(0, firstLineEnd === -1 ? headerBuf.length : firstLineEnd)
    .toString('latin1')
  const match = /^HTTP\/1\.[01] (\d{3})\b/.exec(line)
  return match ? Number(match[1]) : 0
}

function checkProxyAuth(header: string | undefined, expected: Buffer): boolean {
  if (!header) return false
  const b64 = /^Basic\s+(\S+)$/i.exec(header.trim())?.[1]
  if (!b64) return false
  const got = Buffer.from(b64, 'base64')
  if (got.length !== expected.length) return false
  return timingSafeEqual(got, expected)
}

function writeAndEnd(sock: Duplex, text: string): void {
  if (!sock.destroyed && sock.writable) {
    sock.end(text)
  }
}

/**
 * Local HTTP CONNECT -> WebSocket tunnel relay server.
 *
 * Accepts `CONNECT host:port HTTP/1.1` on loopback, verifies the per-process
 * Basic secret, opens an authenticated WebSocket to the upstream proxy, sends
 * the inner CONNECT header frame, and pipes binary WS frames <-> TCP socket.
 */
export function createConnectRelayServer(opts: RelayOptions): http.Server {
  const expectedAuth = Buffer.from(`x:${opts.localToken}`, 'utf8')
  const server = http.createServer((_req, res) => {
    res.writeHead(405, { Connection: 'close' })
    res.end()
  })

  server.on(
    'connect',
    (req: http.IncomingMessage, clientSock: Duplex, head: Buffer) => {
      clientSock.on('error', err => {
        logForDebugging(`[upstreamproxy] client socket error: ${err.message}`)
      })

      const proxyAuthHeader = Array.isArray(req.headers['proxy-authorization'])
        ? req.headers['proxy-authorization'][0]
        : req.headers['proxy-authorization']

      if (!checkProxyAuth(proxyAuthHeader, expectedAuth)) {
        writeAndEnd(
          clientSock,
          'HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="upstreamproxy"\r\nConnection: close\r\n\r\n',
        )
        return
      }

      const target = req.url ?? ''
      if (!TARGET_RE.test(target)) {
        writeAndEnd(
          clientSock,
          'HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n',
        )
        return
      }

      const ws = new WebSocket(opts.wsUrl, {
        headers: opts.getUpstreamHeaders(),
        perMessageDeflate: false,
        handshakeTimeout: DIAL_TIMEOUT_MS,
        rejectUnauthorized: opts.tlsVerify !== false,
      })

      let settled = false
      const dialTimer = setTimeout(() => {
        if (!settled) {
          settled = true
          ws.terminate()
          writeAndEnd(
            clientSock,
            'HTTP/1.1 504 Gateway Timeout\r\nConnection: close\r\n\r\n',
          )
        }
      }, DIAL_TIMEOUT_MS)
      dialTimer.unref()

      const failBeforeTunnel = (statusLine: string): void => {
        if (settled) return
        settled = true
        clearTimeout(dialTimer)
        writeAndEnd(clientSock, `${statusLine}\r\nConnection: close\r\n\r\n`)
      }

      ws.once('unexpected-response', (_wsReq, wsRes) => {
        logForDebugging(
          `[upstreamproxy] upstream upgrade rejected: HTTP ${wsRes.statusCode} for ${target}`,
        )
        wsRes.resume()
        failBeforeTunnel('HTTP/1.1 502 Bad Gateway')
      })

      ws.on('error', err => {
        logForDebugging(
          `[upstreamproxy] ws error (${target}): ${err.message}`,
        )
        if (!settled) {
          failBeforeTunnel('HTTP/1.1 502 Bad Gateway')
        } else {
          clientSock.destroy()
        }
      })

      ws.on('close', () => {
        clearTimeout(dialTimer)
        if (!settled) {
          failBeforeTunnel('HTTP/1.1 502 Bad Gateway')
        } else if (!clientSock.destroyed) {
          clientSock.end()
        }
      })

      clientSock.on('close', () => {
        clearTimeout(dialTimer)
        if (
          ws.readyState === WebSocket.OPEN ||
          ws.readyState === WebSocket.CONNECTING
        ) {
          ws.close()
        }
      })

      ws.once('open', () => {
        let respBuf = Buffer.alloc(0)

        const onHandshakeMessage = (data: WebSocket.RawData): void => {
          respBuf = Buffer.concat([respBuf, chunkToBuffer(data)])
          const end = findHeaderEnd(respBuf)
          if (end === -1) {
            if (respBuf.length > MAX_RESP_HEADER_BYTES) {
              ws.off('message', onHandshakeMessage)
              failBeforeTunnel('HTTP/1.1 502 Bad Gateway')
              ws.close()
            }
            return
          }

          ws.off('message', onHandshakeMessage)
          settled = true
          clearTimeout(dialTimer)

          const headerSlice = respBuf.subarray(0, end + 4)
          const leftover = respBuf.subarray(end + 4)
          const code = parseStatusCode(headerSlice)

          if (code !== 200) {
            logForDebugging(
              `[upstreamproxy] upstream CONNECT ${target} -> HTTP ${code}`,
            )
            clientSock.write(headerSlice)
            if (leftover.length > 0) clientSock.write(leftover)
            clientSock.end()
            ws.close()
            return
          }

          clientSock.write(headerSlice)
          if (leftover.length > 0) clientSock.write(leftover)
          if (head.length > 0) ws.send(head, { binary: true })

          ws.on('message', (chunk: WebSocket.RawData) => {
            const buf = chunkToBuffer(chunk)
            if (!clientSock.write(buf)) {
              ws.pause()
            }
          })
          clientSock.on('drain', () => {
            if (ws.readyState === WebSocket.OPEN) {
              ws.resume()
            }
          })

          clientSock.on('data', (chunk: Buffer) => {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(chunk, { binary: true })
            }
          })
          clientSock.on('end', () => {
            if (ws.readyState === WebSocket.OPEN) {
              ws.close()
            }
          })
        }

        ws.on('message', onHandshakeMessage)
        ws.send(
          Buffer.from(
            `CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`,
            'latin1',
          ),
          { binary: true },
        )
      })
    },
  )

  return server
}
