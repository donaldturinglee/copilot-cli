import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtemp, readFile, rm, writeFile } from 'fs/promises'
import * as net from 'net'
import type { AddressInfo } from 'net'
import { tmpdir } from 'os'
import { join } from 'path'
import React from 'react'
import { WebSocketServer } from 'ws'
import { createBridgePermissionCallbacks } from '../../src/bridge/bridge_permission_callbacks.js'
import { FlushGate } from '../../src/bridge/flush_gate.js'
import {
  createTokenRefreshScheduler,
  decodeJwtExpiry,
  TOKEN_REFRESH_BUFFER_MS,
} from '../../src/bridge/jwt_utils.js'
import {
  BoundedUuidSet,
  toCompatSessionId,
  toInfraSessionId,
} from '../../src/bridge/session_id_compat.js'
import { BridgeDialog } from '../../src/components/bridge_dialog.js'
import { RemoteCallout } from '../../src/components/remote_callout.js'
import {
  PR_SET_DUMPABLE,
  setNonDumpable,
  setPrctlTesterForTests,
  startUpstreamProxy,
} from '../../src/upstreamproxy/upstreamproxy.js'
import { execFileNoThrowWithCwd } from '../../src/utilities/exec_file_no_throw.js'
import {
  exportTieredGitBundle,
  GitBundleTooLargeError,
  replayGitBundle,
} from '../../src/utilities/teleport/git_bundle.js'
import {
  ExitPlanModeScanner,
  ULTRAPLAN_TELEPORT_SENTINEL,
} from '../../src/utilities/ultraplan/ultraplan.js'

function makeTestJwt(expSeconds: number, prefixed = true): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url')
  const payload = Buffer.from(JSON.stringify({ sub: 'worker', exp: expSeconds })).toString('base64url')
  const raw = `${header}.${payload}.sig`
  return prefixed ? `sk-ant-si-${raw}` : raw
}

describe('Phase 10 Step 10.3: Bridge, Git Bundle Teleport, Ultraplan, and UpstreamProxy', () => {
  const tempDirs: string[] = []
  const cleanups: Array<() => Promise<void>> = []

  afterEach(async () => {
    setPrctlTesterForTests(null)
    while (cleanups.length > 0) {
      const fn = cleanups.pop()
      if (fn) await fn().catch(() => {})
    }
    while (tempDirs.length > 0) {
      const d = tempDirs.pop()
      if (d) await rm(d, { recursive: true, force: true }).catch(() => {})
    }
  })

  test('FlushGate, BoundedUuidSet, session ID compat, and 5m JWT refresh scheduler preserve ordering and dedup', async () => {
    const gate = new FlushGate<string>()
    expect(gate.enqueue('live-0')).toBe(false)
    gate.start()
    expect(gate.active).toBe(true)
    expect(gate.enqueue('live-1')).toBe(true)
    expect(gate.enqueue('live-2')).toBe(true)
    expect(gate.pendingCount).toBe(2)
    expect(gate.end()).toEqual(['live-1', 'live-2'])
    expect(gate.active).toBe(false)

    // Deactivate preserves queued items on mid-flush transport drop
    gate.start()
    gate.enqueue('recover-me')
    expect(gate.deactivate()).toEqual(['recover-me'])

    const ring = new BoundedUuidSet(3)
    ring.add('u1')
    ring.add('u2')
    ring.add('u3')
    expect(ring.size).toBe(3)
    ring.add('u4')
    expect(ring.has('u1')).toBe(false)
    expect(ring.has('u4')).toBe(true)

    expect(toCompatSessionId('cse_01_abc')).toBe('session_01_abc')
    expect(toInfraSessionId('session_01_abc')).toBe('cse_01_abc')

    // 5-minute pre-expiry JWT refresh
    expect(TOKEN_REFRESH_BUFFER_MS).toBe(5 * 60 * 1000)
    const expWithinBuffer = Math.floor((Date.now() + 2 * 60 * 1000) / 1000)
    const token = makeTestJwt(expWithinBuffer, true)
    expect(decodeJwtExpiry(token)).toBe(expWithinBuffer)

    const refreshed: Array<{ sid: string; token: string }> = []
    const scheduler = createTokenRefreshScheduler({
      label: 'test',
      getAccessToken: () => 'fresh-oauth-tok',
      onRefresh: (sid, tok) => refreshed.push({ sid, token: tok }),
    })
    scheduler.schedule('sess_jwt_1', token)
    await new Promise(r => setTimeout(r, 40))
    scheduler.cancelAll()
    expect(refreshed).toEqual([{ sid: 'sess_jwt_1', token: 'fresh-oauth-tok' }])
  })

  test('createBridgePermissionCallbacks resolves remote approvals and cancels stale requests cleanly', () => {
    const outboundFrames: Array<Record<string, unknown>> = []
    const callbacks = createBridgePermissionCallbacks(frame => {
      outboundFrames.push(frame as Record<string, unknown>)
    })

    let resolvedDecision: unknown = null
    const reqId = callbacks.sendRequest(
      'Bash',
      { command: 'ls -la' },
      'tu_1',
      {
        description: 'List directory',
        onRemoteResolution: res => {
          resolvedDecision = res
        },
      },
    )
    expect(outboundFrames[0]?.['type']).toBe('control_request')

    const handled = callbacks.handleInboundControlResponse({
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: reqId,
        response: { behavior: 'allow', updatedInput: { command: 'ls -la' } },
      },
    })
    expect(handled).toBe(true)
    expect(resolvedDecision).toEqual({
      behavior: 'allow',
      updatedInput: { command: 'ls -la' },
    })

    // Local resolution cancels pending remote request
    const reqId2 = callbacks.sendRequest('Write', { file_path: 'a.txt' }, 'tu_2', {
      onRemoteResolution: () => {},
    })
    callbacks.cancelRequest(reqId2)
    expect(outboundFrames.at(-1)).toEqual({
      type: 'control_cancel_request',
      request_id: reqId2,
    })

    // Bridge UI components instantiate cleanly
    expect(
      React.isValidElement(
        React.createElement(BridgeDialog, {
          state: 'connected',
          sessionId: 'session_01_ui',
          onClose: () => {},
        }),
      ),
    ).toBe(true)
    expect(
      React.isValidElement(
        React.createElement(RemoteCallout, {
          sessionUrl: 'https://claude.ai/code/session_01_ui',
        }),
      ),
    ).toBe(true)
  })

  test(
    'exportTieredGitBundle and replayGitBundle support full + uncommitted patch replay and tiered downsampling',
    async () => {
      const srcRepo = await mkdtemp(join(tmpdir(), 'p10-src-repo-'))
      const dstRepo = await mkdtemp(join(tmpdir(), 'p10-dst-repo-'))
      tempDirs.push(srcRepo, dstRepo)

      await execFileNoThrowWithCwd('git', ['init', '-b', 'feature/teleport', srcRepo])
      await execFileNoThrowWithCwd('git', ['config', 'user.email', 'test@example.com'], { cwd: srcRepo })
      await execFileNoThrowWithCwd('git', ['config', 'user.name', 'Test User'], { cwd: srcRepo })
      await execFileNoThrowWithCwd('git', ['config', 'commit.gpgsign', 'false'], { cwd: srcRepo })

      await writeFile(join(srcRepo, 'README.md'), '# Hello Teleport\n', 'utf8')
      await execFileNoThrowWithCwd('git', ['add', 'README.md'], { cwd: srcRepo })
      await execFileNoThrowWithCwd('git', ['commit', '-m', 'Initial commit'], { cwd: srcRepo })

      // Uncommitted tracked modification + untracked file
      await writeFile(join(srcRepo, 'README.md'), '# Hello Teleport v2\n', 'utf8')
      await writeFile(join(srcRepo, 'untracked.txt'), 'WIP state\n', 'utf8')

      const exported = await exportTieredGitBundle(srcRepo)
      cleanups.push(exported.cleanup)
      expect(exported.tier).toBe('full')
      expect(exported.diffPatchPath).not.toBeNull()

      const replayed = await replayGitBundle(exported.bundlePath, dstRepo, {
        diffPatchPath: exported.diffPatchPath,
        branchName: exported.branchName,
      })
      expect(replayed.appliedUncommittedPatch).toBe(true)
      expect(replayed.branchName).toBe('feature/teleport')
      expect(await readFile(join(dstRepo, 'README.md'), 'utf8')).toBe(
        '# Hello Teleport v2\n',
      )
      expect(await readFile(join(dstRepo, 'untracked.txt'), 'utf8')).toBe(
        'WIP state\n',
      )

      // Force single_commit downsampling tier + size-cap enforcement
      const singleExport = await exportTieredGitBundle(srcRepo, {
        forceTier: 'single_commit',
      })
      cleanups.push(singleExport.cleanup)
      expect(singleExport.tier).toBe('single_commit')

      await expect(
        exportTieredGitBundle(srcRepo, { maxBytes: 10 }),
      ).rejects.toBeInstanceOf(GitBundleTooLargeError)
    },
    15_000,
  )

  test('ExitPlanModeScanner transitions across rejected -> scanning -> teleport_local and approved', () => {
    const scanner = new ExitPlanModeScanner()
    expect(scanner.state).toBe('scanning')

    // 1. Plan proposed then rejected -> recovers on next ExitPlanMode -> teleport_local
    let res = scanner.ingest([
      {
        uuid: 'ev_1',
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [
            {
              type: 'tool_use',
              id: 'tu_plan_1',
              name: 'ExitPlanMode',
              input: { plan: 'Draft Plan v1' },
            },
          ],
        },
      },
    ])
    expect(res).toEqual({ kind: 'pending', phase: 'plan_ready' })

    res = scanner.ingest([
      {
        uuid: 'ev_2',
        type: 'user',
        message: {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'tu_plan_1',
              is_error: true,
              content: 'Please add rollback steps',
            },
          ],
        },
      },
    ])
    expect(scanner.state).toBe('rejected')
    expect(scanner.rejectCount).toBe(1)

    res = scanner.ingest([
      {
        uuid: 'ev_3',
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [
            {
              type: 'tool_use',
              id: 'tu_plan_2',
              name: 'ExitPlanMode',
              input: { plan: 'Final Plan v2 with rollback' },
            },
          ],
        },
      },
      {
        uuid: 'ev_4',
        type: 'user',
        message: {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'tu_plan_2',
              is_error: true,
              content: `User chose local execution: ${ULTRAPLAN_TELEPORT_SENTINEL}`,
            },
          ],
        },
      },
    ])
    expect(scanner.state).toBe('teleport_local')
    expect(res).toEqual({
      kind: 'teleport_local',
      plan: 'Final Plan v2 with rollback',
    })

    // 2. Approved remote execution path
    const approveScanner = new ExitPlanModeScanner()
    const approved = approveScanner.ingest([
      {
        uuid: 'ev_a1',
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [
            {
              type: 'tool_use',
              id: 'tu_ok',
              name: 'ExitPlanMode',
              input: { plan: 'Cloud Approved Plan' },
            },
          ],
        },
      },
      {
        uuid: 'ev_a2',
        type: 'user',
        message: {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'tu_ok',
              is_error: false,
              content: 'Approved',
            },
          ],
        },
      },
    ])
    expect(approved).toEqual({ kind: 'approved', plan: 'Cloud Approved Plan' })
  })

  test('setNonDumpable invokes prctl(PR_SET_DUMPABLE, 0) and startUpstreamProxy relays HTTP CONNECT over WebSocket', async () => {
    const prctlCalls: Array<[number, number]> = []
    setPrctlTesterForTests((opt, arg2) => {
      prctlCalls.push([opt, arg2])
      return 0
    })
    expect(await setNonDumpable()).toBe(true)
    expect(prctlCalls).toEqual([[PR_SET_DUMPABLE, 0]])

    let capturedAuthHeader = ''
    let capturedConnectTarget = ''
    const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' })
    const wsPort = await new Promise<number>(resolve => {
      wss.on('listening', () => resolve((wss.address() as AddressInfo).port))
    })
    wss.on('connection', (ws, req) => {
      capturedAuthHeader = String(req.headers['authorization'] ?? '')
      let handshakeDone = false
      ws.on('message', data => {
        const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer)
        if (!handshakeDone) {
          handshakeDone = true
          capturedConnectTarget = buf.toString('latin1').split('\r\n')[0] ?? ''
          ws.send(Buffer.from('HTTP/1.1 200 Connection Established\r\n\r\n', 'latin1'))
        } else {
          // Echo uppercased payload back through WS tunnel
          ws.send(Buffer.from(buf.toString('utf8').toUpperCase(), 'utf8'))
        }
      })
    })
    cleanups.push(
      () =>
        new Promise<void>(resolve => {
          wss.close(() => resolve())
        }),
    )

    const proxy = await startUpstreamProxy({
      wsUrl: `ws://127.0.0.1:${wsPort}/v1/bm/cst/sess_proxy_1`,
      getToken: () => 'session_secret_jwt',
    })
    cleanups.push(proxy.stop)

    // Unauthenticated CONNECT must return 407
    const unauthResp = await new Promise<string>((resolve, reject) => {
      const sock = net.connect(proxy.port, '127.0.0.1', () => {
        sock.write('CONNECT api.example.com:443 HTTP/1.1\r\nHost: api.example.com:443\r\n\r\n')
      })
      let acc = ''
      sock.on('data', d => {
        acc += d.toString('latin1')
      })
      sock.on('end', () => resolve(acc))
      sock.on('error', reject)
    })
    expect(unauthResp).toContain('407 Proxy Authentication Required')

    // Authenticated CONNECT tunnels binary TCP <-> WS cleanly
    const basicAuth = Buffer.from(`x:${proxy.localToken}`, 'utf8').toString('base64')
    const echoedPayload = await new Promise<string>((resolve, reject) => {
      const sock = net.connect(proxy.port, '127.0.0.1', () => {
        sock.write(
          `CONNECT api.example.com:443 HTTP/1.1\r\nHost: api.example.com:443\r\nProxy-Authorization: Basic ${basicAuth}\r\n\r\n`,
        )
      })
      let tunnelEstablished = false
      let responseBuf = ''
      sock.on('data', chunk => {
        const text = chunk.toString('utf8')
        if (!tunnelEstablished) {
          responseBuf += text
          if (responseBuf.includes('\r\n\r\n')) {
            expect(responseBuf).toContain('200')
            tunnelEstablished = true
            sock.write('hello-tunnel')
          }
        } else {
          sock.end()
          resolve(text)
        }
      })
      sock.on('error', reject)
    })

    expect(capturedAuthHeader).toBe('Bearer session_secret_jwt')
    expect(capturedConnectTarget).toContain('CONNECT api.example.com:443')
    expect(echoedPayload).toBe('HELLO-TUNNEL')
  })
})
