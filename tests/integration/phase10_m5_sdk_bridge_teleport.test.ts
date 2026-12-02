import { afterEach, describe, expect, test } from 'bun:test'
import * as http from 'http'
import type { AddressInfo } from 'net'
import { WebSocketServer } from 'ws'
import { initBridgeCore } from '../../src/bridge/repl_bridge.js'
import { encodeWorkSecret } from '../../src/bridge/work_secret.js'
import {
  createSyntheticAssistantMessage,
  createToolStub,
} from '../../src/remote/remote_permission_bridge.js'
import { RemoteSessionManager } from '../../src/remote/remote_session_manager.js'
import { DirectConnectSessionManager } from '../../src/server/direct_connect_manager.js'
import { createUserMessage } from '../../src/utilities/messages.js'

describe('Phase 10 M5 Milestone Integration: SDK Control, Bridge Relay, and Remote Sessions', () => {
  const cleanups: Array<() => Promise<void>> = []

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()
      if (fn) await fn().catch(() => {})
    }
  })

  test('initBridgeCore performs full bidirectional Bridge relay, history FlushGate, control handling, and teardown', async () => {
    const postedBatches: unknown[][] = []
    let registeredEnvId = ''
    let archivedSession = false
    let deregisteredEnv = false
    let workPolled = false
    let workAcked = false
    let serverWsClient: import('ws').WebSocket | null = null

    const wss = new WebSocketServer({ noServer: true })
    const httpServer = http.createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
      }
      const bodyText = Buffer.concat(chunks).toString('utf8')
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')

      if (req.method === 'POST' && url.pathname === '/v1/environments/bridge') {
        registeredEnvId = 'env_test_bridge_01'
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            environment_id: registeredEnvId,
            environment_secret: 'env_secret_tok',
          }),
        )
        return
      }

      if (
        req.method === 'GET' &&
        url.pathname === `/v1/environments/${registeredEnvId}/work/poll`
      ) {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        if (!workPolled) {
          workPolled = true
          const port = (httpServer.address() as AddressInfo).port
          const secret = encodeWorkSecret({
            version: 1,
            session_ingress_token: 'ingress_jwt_token_123',
            api_base_url: `http://127.0.0.1:${port}`,
            sources: [],
            auth: [],
          })
          res.end(
            JSON.stringify({
              id: 'work_01',
              environment_id: registeredEnvId,
              state: 'queued',
              data: { type: 'session', id: 'session_01_m5' },
              secret,
              created_at: new Date().toISOString(),
            }),
          )
        } else {
          res.end('null')
        }
        return
      }

      if (
        req.method === 'POST' &&
        url.pathname.endsWith('/work/work_01/ack')
      ) {
        workAcked = true
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end('{}')
        return
      }

      if (req.method === 'POST' && url.pathname.endsWith('/heartbeat')) {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ lease_extended: true, state: 'running' }))
        return
      }

      if (req.method === 'POST' && url.pathname.endsWith('/stop')) {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end('{}')
        return
      }

      if (
        req.method === 'DELETE' &&
        url.pathname === `/v1/environments/bridge/${registeredEnvId}`
      ) {
        deregisteredEnv = true
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end('{}')
        return
      }

      if (req.method === 'POST' && url.pathname.includes('/session_ingress/session/')) {
        const parsed = JSON.parse(bodyText) as { events?: unknown[] }
        if (Array.isArray(parsed.events)) {
          postedBatches.push(parsed.events)
        }
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end('{}')
        return
      }

      res.writeHead(404)
      res.end()
    })

    httpServer.on('upgrade', (req, socket, head) => {
      wss.handleUpgrade(req, socket, head, ws => {
        serverWsClient = ws
        wss.emit('connection', ws, req)
      })
    })

    const port = await new Promise<number>(resolve => {
      httpServer.listen(0, '127.0.0.1', () => {
        resolve((httpServer.address() as AddressInfo).port)
      })
    })
    cleanups.push(
      () =>
        new Promise<void>(resolve => {
          wss.close()
          httpServer.close(() => resolve())
        }),
    )

    const baseUrl = `http://127.0.0.1:${port}`
    const states: string[] = []
    const inboundMessages: unknown[] = []
    let switchedModel: string | undefined

    const initialMsg = createUserMessage({ content: 'Initial local prompt' })

    const handle = await initBridgeCore({
      dir: process.cwd(),
      machineName: 'test-host',
      branch: 'main',
      gitRepoUrl: 'https://github.com/example/repo.git',
      title: 'M5 Test Session',
      baseUrl,
      sessionIngressUrl: baseUrl,
      workerType: 'claude_code',
      getAccessToken: () => 'oauth_test_token',
      createSession: async () => 'session_01_m5',
      archiveSession: async () => {
        archivedSession = true
      },
      initialMessages: [initialMsg],
      onStateChange: s => states.push(s),
      onInboundMessage: msg => {
        inboundMessages.push(msg)
      },
      onSetModel: m => {
        switchedModel = m
      },
    })

    expect(handle).not.toBeNull()
    cleanups.push(async () => {
      await handle?.teardown()
    })

    const deadline = Date.now() + 5_000
    while (
      (!states.includes('connected') || postedBatches.length === 0) &&
      Date.now() < deadline
    ) {
      await new Promise(r => setTimeout(r, 30))
    }

    expect(workPolled).toBe(true)
    expect(workAcked).toBe(true)
    expect(states).toContain('ready')
    expect(states).toContain('connected')
    expect(postedBatches.flat().length).toBeGreaterThanOrEqual(1)

    expect(serverWsClient).not.toBeNull()
    // Echo of our own initial message UUID should be suppressed
    serverWsClient!.send(
      JSON.stringify({
        type: 'user',
        uuid: initialMsg.uuid,
        session_id: 'session_01_m5',
        message: { role: 'user', content: 'Initial local prompt' },
      }) + '\n',
    )
    // Genuine remote user prompt should be delivered once (deduped on repeat)
    const remotePromptFrame = JSON.stringify({
      type: 'user',
      uuid: 'remote-prompt-uuid-1',
      session_id: 'session_01_m5',
      message: { role: 'user', content: 'Hello from web UI' },
    })
    serverWsClient!.send(remotePromptFrame + '\n')
    serverWsClient!.send(remotePromptFrame + '\n')

    // Remote control_request (set_model)
    serverWsClient!.send(
      JSON.stringify({
        type: 'control_request',
        request_id: 'ctrl_set_model_1',
        request: { subtype: 'set_model', model: 'claude-sonnet-4-6' },
      }) + '\n',
    )

    const controlDeadline = Date.now() + 3_000
    while (
      (inboundMessages.length < 1 || switchedModel !== 'claude-sonnet-4-6') &&
      Date.now() < controlDeadline
    ) {
      await new Promise(r => setTimeout(r, 25))
    }

    expect(inboundMessages).toHaveLength(1)
    expect(switchedModel).toBe('claude-sonnet-4-6')

    await handle!.teardown()
    expect(archivedSession).toBe(true)
    expect(deregisteredEnv).toBe(true)
  })

  test('RemoteSessionManager + remotePermissionBridge + DirectConnectSessionManager handle remote tool approval & messaging', async () => {
    const serverReceivedWsFrames: Record<string, unknown>[] = []
    let remoteWsConn: import('ws').WebSocket | null = null

    const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' })
    const wsPort = await new Promise<number>(resolve => {
      wss.on('listening', () => {
        resolve((wss.address() as AddressInfo).port)
      })
    })
    wss.on('connection', ws => {
      remoteWsConn = ws
      ws.on('message', raw => {
        const text = raw.toString('utf8').trim()
        for (const line of text.split('\n')) {
          if (line.trim()) {
            serverReceivedWsFrames.push(JSON.parse(line) as Record<string, unknown>)
          }
        }
      })
    })
    cleanups.push(
      () =>
        new Promise<void>(resolve => {
          wss.close(() => resolve())
        }),
    )

    // 1. RemoteSessionManager with SessionsWebSocket + remotePermissionBridge
    const permissionEvents: Array<{ id: string; toolName: string }> = []
    const sentHttpEvents: unknown[] = []

    const rsm = new RemoteSessionManager(
      {
        sessionId: 'cse_remote_01',
        accessToken: 'tok_remote',
        orgUuid: 'org_uuid_1',
        hasInitialPrompt: false,
      },
      {
        onMessage: () => {},
        onPermissionRequest: (req, reqId) => {
          permissionEvents.push({ id: reqId, toolName: req.toolName })
          const synth = createSyntheticAssistantMessage(req, req.toolUseId)
          expect(synth.type).toBe('assistant')
          const stub = createToolStub(req.toolName)
          expect(stub.isMcp).toBe(true)
        },
      },
      {
        wsOptions: {
          wsUrlResolver: () => `ws://127.0.0.1:${wsPort}`,
        },
        sendEventFn: async (_sid, content) => {
          sentHttpEvents.push(content)
          return true
        },
      },
    )
    rsm.connect()
    cleanups.push(async () => rsm.disconnect())

    const waitConn = Date.now() + 3_000
    while (!remoteWsConn && Date.now() < waitConn) {
      await new Promise(r => setTimeout(r, 20))
    }
    expect(remoteWsConn).not.toBeNull()

    remoteWsConn!.send(
      JSON.stringify({
        type: 'control_request',
        request_id: 'perm_req_99',
        request: {
          subtype: 'can_use_tool',
          tool_name: 'mcp__cloud__deploy',
          tool_use_id: 'tu_99',
          input: { env: 'staging' },
        },
      }) + '\n',
    )

    const waitPerm = Date.now() + 3_000
    while (permissionEvents.length === 0 && Date.now() < waitPerm) {
      await new Promise(r => setTimeout(r, 20))
    }
    expect(permissionEvents).toEqual([
      { id: 'perm_req_99', toolName: 'mcp__cloud__deploy' },
    ])

    rsm.respondToPermissionRequest('perm_req_99', {
      behavior: 'allow',
      updatedInput: { env: 'staging' },
    })

    const waitResp = Date.now() + 3_000
    while (
      !serverReceivedWsFrames.some(f => f['type'] === 'control_response') &&
      Date.now() < waitResp
    ) {
      await new Promise(r => setTimeout(r, 20))
    }
    expect(
      serverReceivedWsFrames.some(f => f['type'] === 'control_response'),
    ).toBe(true)

    await rsm.sendMessage('Continue deployment')
    expect(sentHttpEvents).toContain('Continue deployment')
    rsm.disconnect()

    // 2. DirectConnectSessionManager over WS
    serverReceivedWsFrames.length = 0
    let dcConnected = false
    const dcManager = new DirectConnectSessionManager(
      {
        serverUrl: `http://127.0.0.1:${wsPort}`,
        sessionId: 'dc_sess_1',
      },
      `ws://127.0.0.1:${wsPort}`,
      {
        onMessage: () => {},
        onPermissionRequest: () => {},
        onConnected: () => {
          dcConnected = true
        },
      },
    )
    dcManager.connect()
    cleanups.push(async () => dcManager.disconnect())

    const waitDc = Date.now() + 3_000
    while (!dcConnected && Date.now() < waitDc) {
      await new Promise(r => setTimeout(r, 20))
    }
    expect(dcConnected).toBe(true)
    expect(await dcManager.sendMessage('Ping direct connect')).toBe(true)

    const waitUserFrame = Date.now() + 3_000
    while (
      !serverReceivedWsFrames.some(f => f['type'] === 'user') &&
      Date.now() < waitUserFrame
    ) {
      await new Promise(r => setTimeout(r, 20))
    }
    expect(serverReceivedWsFrames.some(f => f['type'] === 'user')).toBe(true)
    dcManager.disconnect()
  })
})
