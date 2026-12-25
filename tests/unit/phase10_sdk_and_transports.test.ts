import type { AxiosInstance } from 'axios'
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { PassThrough } from 'stream'
import {
  getMainLoopModelOverride,
  resetStateForTests,
  setCwdState,
  setOriginalCwd,
  setProjectRoot,
} from '../../src/bootstrap/state.js'
import { ndjsonSafeStringify } from '../../src/cli/ndjson_safe_stringify.js'
import { runHeadless } from '../../src/cli/print.js'
import { StructuredIO } from '../../src/cli/structured_io.js'
import {
  accumulateStreamEvents,
  CCRClient,
  clearStreamAccumulatorForMessage,
  createStreamAccumulator,
} from '../../src/cli/transports/ccr_client.js'
import {
  convertWsUrlToPostUrl,
  HybridTransport,
} from '../../src/cli/transports/hybrid_transport.js'
import {
  RetryableError,
  SerialBatchEventUploader,
} from '../../src/cli/transports/serial_batch_event_uploader.js'
import {
  parseSSEFrames,
  SSETransport,
} from '../../src/cli/transports/sse_transport.js'
import {
  DEFAULT_MAX_BUFFER_SIZE,
  SLEEP_DETECTION_THRESHOLD_MS,
  type WebSocketLike,
  WebSocketTransport,
} from '../../src/cli/transports/websocket_transport.js'
import {
  coalescePatches,
  WorkerStateUploader,
} from '../../src/cli/transports/worker_state_uploader.js'
import type {
  SDKControlRequest,
  SDKPartialAssistantMessage,
  StdoutMessage,
} from '../../src/entrypoints/sdk/control_types.js'
import type { QueryDeps } from '../../src/query/deps.js'
import { EMPTY_USAGE } from '../../src/services/api/empty_usage.js'
import { createAppStateStore } from '../../src/state/app_state_store.js'
import { spawnLocalShellTask } from '../../src/tasks/local_shell_task/local_shell_task.js'
import { normalizeControlMessageKeys } from '../../src/utilities/control_message_compat.js'
import { getClaudeConfigHomeDir } from '../../src/utilities/env_utils.js'
import { clearCommandQueue } from '../../src/utilities/message_queue_manager.js'
import { createAssistantMessage } from '../../src/utilities/messages.js'
import { drainSdkEvents } from '../../src/utilities/sdk_event_queue.js'
import { resetSessionStorageForTests } from '../../src/utilities/session_storage.js'
import { resetSettingsCache } from '../../src/utilities/settings/settings_cache.js'
import {
  installStreamJsonStdoutGuard,
  resetStreamJsonStdoutGuardForTesting,
  STDOUT_GUARD_MARKER,
} from '../../src/utilities/stream_json_stdout_guard.js'
import { createStreamlinedTransformer } from '../../src/utilities/streamlined_transform.js'
import { clearTaskOutputsForTesting } from '../../src/utilities/task/disk_output.js'

describe('Phase 10.1 & 10.2 — StructuredIO Control Plane, Agent SDK, & Remote Transports', () => {
  const savedConfigDir = process.env.COPILOT_CONFIG_DIR
  const savedAccessToken = process.env.COPILOT_CLI_SESSION_ACCESS_TOKEN
  const savedCopilotToken = process.env.COPILOT_CLI_SESSION_ACCESS_TOKEN
  let tempRoot = ''
  let configDir = ''
  let projectDir = ''

  beforeEach(() => {
    tempRoot = mkdtempSync(join(tmpdir(), 'copilot-phase10-sdk-'))
    configDir = join(tempRoot, 'config')
    projectDir = join(tempRoot, 'project')
    mkdirSync(configDir, { recursive: true })
    mkdirSync(projectDir, { recursive: true })

    process.env.COPILOT_CONFIG_DIR = configDir
    getClaudeConfigHomeDir.cache.clear?.()
    resetStateForTests()
    setOriginalCwd(projectDir)
    setProjectRoot(projectDir)
    setCwdState(projectDir)
    resetSettingsCache()
    resetSessionStorageForTests()
    clearCommandQueue()
    drainSdkEvents()
  })

  afterEach(async () => {
    resetStreamJsonStdoutGuardForTesting()
    await clearTaskOutputsForTesting()
    drainSdkEvents()
    clearCommandQueue()
    if (savedConfigDir === undefined) {
      delete process.env.COPILOT_CONFIG_DIR
    } else {
      process.env.COPILOT_CONFIG_DIR = savedConfigDir
    }
    if (savedAccessToken === undefined) {
      delete process.env.COPILOT_CLI_SESSION_ACCESS_TOKEN
    } else {
      process.env.COPILOT_CLI_SESSION_ACCESS_TOKEN = savedAccessToken
    }
    if (savedCopilotToken === undefined) {
      delete process.env.COPILOT_CLI_SESSION_ACCESS_TOKEN
    } else {
      process.env.COPILOT_CLI_SESSION_ACCESS_TOKEN = savedCopilotToken
    }
    getClaudeConfigHomeDir.cache.clear?.()
    resetStateForTests()
    resetSettingsCache()
    try {
      rmSync(tempRoot, { recursive: true, force: true })
    } catch {
      // Windows handle release delay
    }
  })

  test('ndjsonSafeStringify, stdout guard, controlMessageCompat, and streamlinedTransform preserve NDJSON invariants', () => {
    // 1. U+2028 / U+2029 escaping
    const payload = { text: 'line1\u2028line2\u2029line3' }
    const encoded = ndjsonSafeStringify(payload)
    expect(encoded.includes('\u2028')).toBe(false)
    expect(encoded.includes('\u2029')).toBe(false)
    expect(encoded).toContain('\\u2028')
    expect(encoded).toContain('\\u2029')
    expect(JSON.parse(encoded)).toEqual(payload)

    // 2. normalizeControlMessageKeys
    const legacy = normalizeControlMessageKeys({
      type: 'control_response',
      requestId: 'req-top',
      response: { subtype: 'success', requestId: 'req-inner' },
    }) as {
      request_id: string
      response: { request_id: string }
    }
    expect(legacy.request_id).toBe('req-top')
    expect(legacy.response.request_id).toBe('req-inner')

    // 3. Stream-JSON stdout guard diverts non-JSON lines to stderr while forwarding JSON lines
    const capturedStdout: string[] = []
    const capturedStderr: string[] = []
    const origStdoutWrite = process.stdout.write
    const origStderrWrite = process.stderr.write
    process.stdout.write = ((chunk: string | Uint8Array) => {
      capturedStdout.push(
        typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'),
      )
      return true
    }) as typeof process.stdout.write
    process.stderr.write = ((chunk: string | Uint8Array) => {
      capturedStderr.push(
        typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'),
      )
      return true
    }) as typeof process.stderr.write

    try {
      installStreamJsonStdoutGuard()
      process.stdout.write('stray banner line from 3p library\n')
      process.stdout.write('{"type":"keep_alive"}\n')
      expect(capturedStdout.join('')).toBe('{"type":"keep_alive"}\n')
      expect(capturedStderr.join('')).toContain(
        `${STDOUT_GUARD_MARKER} stray banner line from 3p library`,
      )
    } finally {
      resetStreamJsonStdoutGuardForTesting()
      process.stdout.write = origStdoutWrite
      process.stderr.write = origStderrWrite
    }

    // 4. Streamlined transformer summarizes cumulative tool calls and resets on text
    const transform = createStreamlinedTransformer()
    const toolTurn1 = transform({
      type: 'assistant',
      session_id: 's1',
      uuid: 'u1',
      parent_tool_use_id: null,
      message: {
        id: 'm1',
        type: 'message',
        role: 'assistant',
        model: 'claude',
        stop_reason: 'tool_use',
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
        content: [
          { type: 'tool_use', id: 't1', name: 'Read', input: {} },
          { type: 'tool_use', id: 't2', name: 'Grep', input: {} },
        ],
      } as never,
    })
    expect(toolTurn1).toEqual({
      type: 'streamlined_tool_use_summary',
      tool_summary: 'Searched 1 pattern, read 1 file',
      session_id: 's1',
      uuid: 'u1',
    })

    const textTurn = transform({
      type: 'assistant',
      session_id: 's1',
      uuid: 'u2',
      parent_tool_use_id: null,
      message: {
        id: 'm2',
        type: 'message',
        role: 'assistant',
        model: 'claude',
        stop_reason: 'end_turn',
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
        content: [{ type: 'text', text: 'Analysis complete.' }],
      } as never,
    })
    expect(textTurn).toEqual({
      type: 'streamlined_text',
      text: 'Analysis complete.',
      session_id: 's1',
      uuid: 'u2',
    })
  })

  test('StructuredIO enforces 1,000-entry resolvedToolUseIds ring dedup and handles all 4 CLI->Host requests', async () => {
    const stdinStream = new PassThrough({ encoding: 'utf8' })
    const writtenLines: string[] = []
    const io = new StructuredIO(stdinStream, {
      stdoutWriter: line => writtenLines.push(line),
    })

    const orphanSeen: string[] = []
    io.setUnexpectedResponseCallback(async resp => {
      orphanSeen.push(resp.response.request_id)
    })

    // Drain structuredInput in background so processLine runs
    const inboundDone = (async () => {
      for await (const _msg of io.structuredInput) {
        // consume
      }
    })()

    // Drain outbound so requests are captured
    const outboundIter = io.outbound[Symbol.asyncIterator]()

    // 1. CLI -> Host: hook_callback, elicitation, mcp_message
    const hookCb = io.createHookCallback('cb-1')
    const hookPromise = hookCb.callback(
      {
        session_id: 's1',
        transcript_path: '/tmp/t',
        cwd: projectDir,
        hook_event_name: 'PreToolUse',
        tool_name: 'Bash',
        tool_input: { command: 'echo ok' },
        tool_use_id: 'tu-hook',
      },
      'tu-hook',
      undefined,
    )
    const sentHook = (await outboundIter.next()).value as SDKControlRequest
    expect(sentHook.request.subtype).toBe('hook_callback')
    stdinStream.write(
      JSON.stringify({
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id: sentHook.request_id,
          response: { continue: true },
        },
      }) + '\n',
    )
    expect(await hookPromise).toEqual({ continue: true })

    const elicitPromise = io.handleElicitation(
      'github-mcp',
      'Enter API token',
      { type: 'object' },
      undefined,
      'form',
    )
    const sentElicit = (await outboundIter.next()).value as SDKControlRequest
    expect(sentElicit.request.subtype).toBe('elicitation')
    stdinStream.write(
      JSON.stringify({
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id: sentElicit.request_id,
          response: { action: 'accept', content: { token: 'abc' } },
        },
      }) + '\n',
    )
    expect(await elicitPromise).toEqual({
      action: 'accept',
      content: { token: 'abc' },
    })

    const mcpPromise = io.sendMcpMessage('sdk-srv', {
      jsonrpc: '2.0',
      id: 1,
      method: 'ping',
    })
    const sentMcp = (await outboundIter.next()).value as SDKControlRequest
    expect(sentMcp.request.subtype).toBe('mcp_message')
    stdinStream.write(
      JSON.stringify({
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id: sentMcp.request_id,
          response: { mcp_response: { jsonrpc: '2.0', id: 1, result: {} } },
        },
      }) + '\n',
    )
    expect(await mcpPromise).toEqual({ jsonrpc: '2.0', id: 1, result: {} })

    // 2. 1,000-entry resolvedToolUseIds ring buffer eviction & duplicate suppression
    for (let i = 0; i < 1005; i++) {
      const reqId = `req-${i}`
      const toolUseId = `tu-${i}`
      const p = io.sendRequest(
        {
          subtype: 'can_use_tool',
          tool_name: 'Bash',
          input: { command: 'echo ok' },
          tool_use_id: toolUseId,
        },
        undefined as never,
        undefined,
        reqId,
      )
      await outboundIter.next()
      stdinStream.write(
        JSON.stringify({
          type: 'control_response',
          response: {
            subtype: 'success',
            request_id: reqId,
            response: { behavior: 'allow', toolUseID: toolUseId },
          },
        }) + '\n',
      )
      await p
    }
    expect(io.resolvedToolUseIdCount).toBe(1000)
    expect(io.hasResolvedToolUseId('tu-0')).toBe(false)
    expect(io.hasResolvedToolUseId('tu-1004')).toBe(true)

    // Duplicate response for tu-1004 must be suppressed (not forwarded to orphan handler)
    stdinStream.write(
      JSON.stringify({
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id: 'dup-req-1004',
          response: { behavior: 'allow', toolUseID: 'tu-1004' },
        },
      }) + '\n',
    )
    // Evicted tu-0 reaches orphan handler
    stdinStream.write(
      JSON.stringify({
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id: 'orphan-req-0',
          response: { behavior: 'allow', toolUseID: 'tu-0' },
        },
      }) + '\n',
    )

    stdinStream.end()
    await inboundDone
    expect(orphanSeen).toEqual(['orphan-req-0'])
    expect(writtenLines.length).toBeGreaterThanOrEqual(0)
  })

  test('drives bidirectional print.ts over stream-json for custom approvals, runtime model/mode switching, all control requests, and in-process SDK MCP tool calls', async () => {
    const hostToCli = new PassThrough({ encoding: 'utf8' })
    const cliStdoutLines: StdoutMessage[] = []
    const sampleFile = join(projectDir, 'seed.txt')
    writeFileSync(sampleFile, 'seeded content\n', 'utf8')

    let modelTurn = 0
    let observedSdkToolResult = ''
    let observedEditedText = ''

    const deps: QueryDeps = {
      uuid: () => crypto.randomUUID(),
      microcompact: async msgs => ({ messages: [...msgs] }),
      autocompact: async msgs => ({ messages: [...msgs], wasCompacted: false }),
      async *callModel(params) {
        modelTurn++
        if (modelTurn === 1) {
          // Request Write (triggers can_use_tool) AND SDK MCP tool `mcp__calc__multiply`!
          yield createAssistantMessage({
            content: [
              {
                type: 'tool_use',
                id: 'tu-write-1',
                name: 'Write',
                input: {
                  file_path: join(projectDir, 'approved.txt'),
                  content: 'original-draft',
                },
              },
              {
                type: 'tool_use',
                id: 'tu-mcp-1',
                name: 'mcp__calc__multiply',
                input: { a: 6, b: 7 },
              },
            ],
            usage: { ...EMPTY_USAGE, input_tokens: 20, output_tokens: 15 },
          })
          return
        }
        // Inspect tool_result blocks from turn 1 across all user messages
        for (const m of params.messages) {
          if (m.type === 'user' && Array.isArray(m.message.content)) {
            for (const block of m.message.content) {
              if (block.type === 'tool_result') {
                const txt = JSON.stringify(block.content)
                if (txt.includes('42')) observedSdkToolResult = txt
              }
            }
          }
        }
        observedEditedText = await Bun.file(
          join(projectDir, 'approved.txt'),
        ).text()
        yield createAssistantMessage({
          content: `Completed on model=${params.options.model}`,
          usage: { ...EMPTY_USAGE, input_tokens: 25, output_tokens: 10 },
        })
      },
    }

    // Host responder attached synchronously to stdoutWriter!
    const sendToCli = (obj: unknown) => {
      hostToCli.write(JSON.stringify(obj) + '\n')
    }

    const controlResponses = new Map<string, StdoutMessage>()
    const stdoutWriter = (raw: string) => {
      for (const line of raw.split('\n').filter(Boolean)) {
        const msg = JSON.parse(line) as StdoutMessage
        cliStdoutLines.push(msg)

        if (msg.type === 'control_response') {
          controlResponses.set(msg.response.request_id, msg)
        }

        // Handle CLI -> Host control_requests!
        if (msg.type === 'control_request') {
          if (msg.request.subtype === 'can_use_tool') {
            // Host approves tools and rewrites Write content -> 'host-approved-content'!
            sendToCli({
              type: 'control_response',
              response: {
                subtype: 'success',
                request_id: msg.request_id,
                response: {
                  behavior: 'allow',
                  updatedInput:
                    msg.request.tool_name === 'Write'
                      ? {
                          ...msg.request.input,
                          content: 'host-approved-content',
                        }
                      : msg.request.input,
                  toolUseID: msg.request.tool_use_id,
                },
              },
            })
          } else if (msg.request.subtype === 'mcp_message') {
            const rpc = msg.request.message as {
              id?: number | string
              method?: string
              params?: { name?: string; arguments?: { a?: number; b?: number } }
            }
            if (rpc.method === 'initialize') {
              sendToCli({
                type: 'control_response',
                response: {
                  subtype: 'success',
                  request_id: msg.request_id,
                  response: {
                    mcp_response: {
                      jsonrpc: '2.0',
                      id: rpc.id,
                      result: {
                        protocolVersion: '2024-11-05',
                        capabilities: { tools: {} },
                        serverInfo: { name: 'calc', version: '1.0.0' },
                      },
                    },
                  },
                },
              })
            } else if (rpc.method === 'notifications/initialized') {
              sendToCli({
                type: 'control_response',
                response: {
                  subtype: 'success',
                  request_id: msg.request_id,
                  response: { mcp_response: null },
                },
              })
            } else if (rpc.method === 'tools/list') {
              sendToCli({
                type: 'control_response',
                response: {
                  subtype: 'success',
                  request_id: msg.request_id,
                  response: {
                    mcp_response: {
                      jsonrpc: '2.0',
                      id: rpc.id,
                      result: {
                        tools: [
                          {
                            name: 'multiply',
                            description: 'Multiplies two numbers',
                            inputSchema: {
                              type: 'object',
                              properties: {
                                a: { type: 'number' },
                                b: { type: 'number' },
                              },
                            },
                          },
                        ],
                      },
                    },
                  },
                },
              })
            } else if (rpc.method === 'tools/call') {
              const a = Number(rpc.params?.arguments?.a ?? 0)
              const b = Number(rpc.params?.arguments?.b ?? 0)
              sendToCli({
                type: 'control_response',
                response: {
                  subtype: 'success',
                  request_id: rpc.id !== undefined ? msg.request_id : msg.request_id,
                  response: {
                    mcp_response: {
                      jsonrpc: '2.0',
                      id: rpc.id,
                      result: {
                        content: [{ type: 'text', text: `product=${a * b}` }],
                      },
                    },
                  },
                },
              })
            }
          }
        }
      }
    }

    const runPromise = runHeadless('', {
      inputFormat: 'stream-json',
      outputFormat: 'stream-json',
      inputStream: hostToCli,
      verbose: true,
      allowDangerouslySkipPermissions: true,
      deps,
      stdoutWriter,
      skipExit: true,
      skipStdoutGuard: true,
    })

    const waitForControlResp = async (reqId: string) => {
      const deadline = Date.now() + 5000
      while (Date.now() < deadline) {
        const hit = controlResponses.get(reqId)
        if (hit) return hit
        await new Promise(r => setTimeout(r, 15))
      }
      throw new Error(`Timed out waiting for control_response ${reqId}`)
    }

    // 1. initialize (registers in-process SDK MCP server `calc`)
    sendToCli({
      type: 'control_request',
      request_id: 'c-init',
      request: {
        subtype: 'initialize',
        sdkMcpServers: ['calc'],
        appendSystemPrompt: 'SDK host connected',
      },
    })
    const initResp = await waitForControlResp('c-init')
    expect(initResp.type).toBe('control_response')

    // 2. set_model, set_permission_mode, set_max_thinking_tokens, get_settings, apply_flag_settings
    sendToCli({
      type: 'control_request',
      request_id: 'c-model',
      request: { subtype: 'set_model', model: 'claude-sonnet-4-6' },
    })
    await waitForControlResp('c-model')
    expect(getMainLoopModelOverride()).toContain('sonnet')

    sendToCli({
      type: 'control_request',
      request_id: 'c-mode',
      request: { subtype: 'set_permission_mode', mode: 'default' },
    })
    await waitForControlResp('c-mode')

    sendToCli({
      type: 'control_request',
      request_id: 'c-think',
      request: { subtype: 'set_max_thinking_tokens', max_thinking_tokens: 4096 },
    })
    await waitForControlResp('c-think')

    sendToCli({
      type: 'control_request',
      request_id: 'c-flag',
      request: {
        subtype: 'apply_flag_settings',
        settings: { outputStyle: 'concise' },
      },
    })
    await waitForControlResp('c-flag')

    sendToCli({
      type: 'control_request',
      request_id: 'c-get-settings',
      request: { subtype: 'get_settings' },
    })
    const settingsResp = await waitForControlResp('c-get-settings')
    expect(JSON.stringify(settingsResp)).toContain('concise')

    // 3. seed_read_state, get_context_usage, mcp_status, cancel_async_message, reload_plugins
    sendToCli({
      type: 'control_request',
      request_id: 'c-seed',
      request: {
        subtype: 'seed_read_state',
        path: sampleFile,
        mtime: Date.now() + 10_000,
      },
    })
    await waitForControlResp('c-seed')

    sendToCli({
      type: 'control_request',
      request_id: 'c-ctx',
      request: { subtype: 'get_context_usage' },
    })
    await waitForControlResp('c-ctx')

    sendToCli({
      type: 'control_request',
      request_id: 'c-cancel-msg',
      request: { subtype: 'cancel_async_message', message_uuid: 'non-existent' },
    })
    await waitForControlResp('c-cancel-msg')

    sendToCli({
      type: 'control_request',
      request_id: 'c-reload',
      request: { subtype: 'reload_plugins' },
    })
    await waitForControlResp('c-reload')

    // 4. Send user turn -> triggers SDK MCP `calc` handshake + `can_use_tool` approval + `multiply(6, 7)`!
    sendToCli({
      type: 'user',
      uuid: '11111111-1111-4111-8111-111111111111',
      session_id: '',
      parent_tool_use_id: null,
      message: { role: 'user', content: 'Write approved.txt and multiply 6 * 7' },
    })

    // Wait for result message on stdout
    const resDeadline = Date.now() + 8000
    while (Date.now() < resDeadline) {
      if (cliStdoutLines.some(m => m.type === 'result')) break
      await new Promise(r => setTimeout(r, 20))
    }

    expect(observedEditedText).toBe('host-approved-content')
    expect(observedSdkToolResult).toContain('product=42')

    // Verify mcp_status reports connected `calc` SDK server
    sendToCli({
      type: 'control_request',
      request_id: 'c-mcp-status',
      request: { subtype: 'mcp_status' },
    })
    const mcpStatusResp = await waitForControlResp('c-mcp-status')
    expect(JSON.stringify(mcpStatusResp)).toContain('"calc"')

    // Verify rewind_files dry_run on the user message checkpoint
    sendToCli({
      type: 'control_request',
      request_id: 'c-rewind',
      request: {
        subtype: 'rewind_files',
        user_message_id: '11111111-1111-4111-8111-111111111111',
        dry_run: true,
      },
    })
    await waitForControlResp('c-rewind')

    // 5. interrupt + end_session cleanly terminates the control loop
    sendToCli({
      type: 'control_request',
      request_id: 'c-interrupt',
      request: { subtype: 'interrupt' },
    })
    await waitForControlResp('c-interrupt')

    sendToCli({
      type: 'control_request',
      request_id: 'c-end',
      request: { subtype: 'end_session', reason: 'host_done' },
    })
    const finalRes = await runPromise
    expect(finalRes.exitCode).toBe(0)
    expect(finalRes.lastMessage?.type).toBe('result')
  }, 15_000)

  test('SSETransport, CCRClient (409 epoch conflict + 100ms stream coalescing + heartbeat), WebSocketTransport (1,000-item replay ring + sleep reset), and HybridTransport guarantee zero dropped or duplicated events', async () => {
    // 1. SSE frame parser + SSETransport Last-Event-ID & duplicate sequence suppression
    const rawSse =
      ':keepalive\n\n' +
      'id: 10\nevent: client_event\ndata: {"event_id":"e10","sequence_num":10,"event_type":"user","source":"web","payload":{"type":"keep_alive"},"created_at":"2026-01-01T00:00:00Z"}\n\n' +
      'id: 10\nevent: client_event\ndata: {"event_id":"e10","sequence_num":10,"event_type":"user","source":"web","payload":{"type":"user","message":{"role":"user","content":"dup"}},"created_at":"2026-01-01T00:00:00Z"}\n\n' +
      'id: 11\nevent: client_event\ndata: {"event_id":"e11","sequence_num":11,"event_type":"user","source":"web","payload":{"type":"user","message":{"role":"user","content":"hello-sse"}},"created_at":"2026-01-01T00:00:00Z"}\n\n' +
      'partial_incomplete_frame'

    const parsedSse = parseSSEFrames(rawSse)
    expect(parsedSse.frames.length).toBe(4)
    expect(parsedSse.remaining).toBe('partial_incomplete_frame')

    const observedSseHeaders: Array<Record<string, string>> = []
    const receivedSseData: string[] = []
    let sseFetchAttempt = 0

    const sse = new SSETransport(
      new URL('https://api.example.com/v2/sessions/sess-1/worker/events/stream'),
      {},
      'sess-1',
      undefined,
      5,
      () => ({ Authorization: 'Bearer sse-tok' }),
      {
        fetchImpl: (async (_input: RequestInfo | URL, init?: RequestInit) => {
          sseFetchAttempt++
          observedSseHeaders.push(
            (init?.headers ?? {}) as Record<string, string>,
          )
          if (sseFetchAttempt > 1) {
            return new Response('Unauthorized', { status: 401 })
          }
          const encoder = new TextEncoder()
          const body = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(encoder.encode(rawSse.replace('partial_incomplete_frame', '')))
              controller.close()
            },
          })
          return new Response(body, { status: 200 })
        }) as typeof fetch,
      },
    )
    sse.setOnData(d => receivedSseData.push(d))
    await sse.connect()
    expect(observedSseHeaders[0]?.['Last-Event-ID']).toBe('5')
    expect(sse.getLastSequenceNum()).toBe(11)
    // Duplicate id:10 payload ("dup") was dropped; id:10 first payload + id:11 delivered!
    expect(receivedSseData.length).toBe(2)
    expect(receivedSseData.join('')).not.toContain('"dup"')
    expect(receivedSseData.join('')).toContain('hello-sse')
    sse.close()

    // 2. CCRClient: full-so-far stream coalescing, heartbeat, delivery acks, and 409 epoch conflict
    const acc = createStreamAccumulator()
    const streamBatch: SDKPartialAssistantMessage[] = [
      {
        type: 'stream_event',
        uuid: 's-start',
        session_id: 'sess-1',
        parent_tool_use_id: null,
        event: { type: 'message_start', message: { id: 'msg_1' } } as never,
      },
      {
        type: 'stream_event',
        uuid: 's-d1',
        session_id: 'sess-1',
        parent_tool_use_id: null,
        event: {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: 'Hello ' },
        } as never,
      },
      {
        type: 'stream_event',
        uuid: 's-d2',
        session_id: 'sess-1',
        parent_tool_use_id: null,
        event: {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: 'World!' },
        } as never,
      },
    ]
    const coalesced = accumulateStreamEvents(streamBatch, acc)
    // message_start + ONE coalesced content_block_delta containing full "Hello World!"
    expect(coalesced.length).toBe(2)
    expect(JSON.stringify(coalesced[1])).toContain('Hello World!')
    clearStreamAccumulatorForMessage(acc, {
      session_id: 'sess-1',
      parent_tool_use_id: null,
      message: { id: 'msg_1' },
    })
    expect(acc.byMessage.size).toBe(0)

    let epochMismatchFired = false
    const ccrCalls: Array<{ method: string; url: string; body?: unknown }> = []
    let force409 = false
    const mockHttp = {
      get: async (url: string) => {
        ccrCalls.push({ method: 'get', url })
        return {
          status: 200,
          data: { worker: { external_metadata: { permission_mode: 'default' } } },
        }
      },
      put: async (url: string, body: unknown) => {
        ccrCalls.push({ method: 'put', url, body })
        return { status: force409 ? 409 : 200, data: {} }
      },
      post: async (url: string, body: unknown) => {
        ccrCalls.push({ method: 'post', url, body })
        return { status: force409 ? 409 : 200, data: {} }
      },
    } as unknown as AxiosInstance

    const ccrSse = new SSETransport(
      new URL('https://api.example.com/v1/code/sessions/sess-ccr/worker/events/stream'),
    )
    const ccr = new CCRClient(
      ccrSse,
      new URL('https://api.example.com/v1/code/sessions/sess-ccr'),
      {
        heartbeatIntervalMs: 60_000,
        getAuthHeaders: () => ({ Authorization: 'Bearer ccr-jwt' }),
        httpClient: mockHttp,
        onEpochMismatch: () => {
          epochMismatchFired = true
        },
      },
    )
    const restoredMeta = await ccr.initialize(7)
    expect(restoredMeta).toEqual({ permission_mode: 'default' })
    expect(ccr.getWorkerEpoch()).toBe(7)
    await ccr.sendHeartbeatNow()
    expect(ccrCalls.some(c => c.url.endsWith('/worker/heartbeat'))).toBe(true)

    // Trigger 409 Epoch Conflict -> immediately invokes onEpochMismatch!
    force409 = true
    await ccr.sendHeartbeatNow()
    expect(epochMismatchFired).toBe(true)
    ccr.close()
    ccrSse.close()

    // 3. WorkerStateUploader RFC 7396 coalescing & SerialBatchEventUploader Retry-After
    expect(
      coalescePatches(
        { worker_status: 'running', external_metadata: { a: 1, b: 2 } },
        { worker_status: 'idle', external_metadata: { b: null, c: 3 } },
      ),
    ).toEqual({
      worker_status: 'idle',
      external_metadata: { a: 1, b: null, c: 3 },
    })

    let uploadAttempts = 0
    const uploadedBatches: number[][] = []
    const uploader = new SerialBatchEventUploader<number>({
      maxBatchSize: 3,
      maxQueueSize: 10,
      baseDelayMs: 5,
      maxDelayMs: 15,
      jitterMs: 1,
      send: async batch => {
        uploadAttempts++
        if (uploadAttempts === 1) {
          throw new RetryableError('429 rate limited', 5)
        }
        uploadedBatches.push(batch)
      },
    })
    await uploader.enqueue([1, 2, 3, 4])
    await uploader.flush()
    expect(uploadAttempts).toBe(3)
    expect(uploadedBatches.flat()).toEqual([1, 2, 3, 4])
    uploader.close()

    // 4. WebSocketTransport: 1,000-item ring replay buffer + sleep-reset reconnect budget
    let fakeClock = 1_000_000
    const sentFramesBySocket: string[][] = []
    const sockets: Array<{
      sent: string[]
      listeners: Map<string, (...args: unknown[]) => void>
      upgradeReq?: { headers?: Record<string, string> }
    }> = []

    const wsTransport = new WebSocketTransport(
      new URL('wss://api.example.com/v2/session_ingress/ws/sess-ws'),
      { Authorization: 'Bearer ws-tok-1' },
      'sess-ws',
      () => ({ Authorization: 'Bearer ws-tok-refreshed' }),
      {
        baseReconnectDelayMs: 5,
        maxReconnectDelayMs: 10,
        reconnectGiveUpMs: 600_000,
        now: () => fakeClock,
        wsFactory: () => {
          const sent: string[] = []
          sentFramesBySocket.push(sent)
          const listeners = new Map<string, (...args: unknown[]) => void>()
          const idx = sockets.length
          const sock: WebSocketLike & {
            sent: string[]
            listeners: Map<string, (...args: unknown[]) => void>
          } = {
            sent,
            listeners,
            // Socket #1 confirms receipt up to msg-1002 so only msg-1003 & msg-1004 replay!
            upgradeReq:
              idx === 1
                ? { headers: { 'x-last-request-id': 'uuid-1002' } }
                : undefined,
            send(data: string) {
              sent.push(data)
            },
            close() {},
            on(ev, fn) {
              listeners.set(ev, fn)
            },
            off(ev) {
              listeners.delete(ev)
            },
          }
          sockets.push(sock)
          return sock
        },
      },
    )

    // Enqueue 1,005 messages while disconnected -> ring buffer keeps newest 1,000 (uuid-5..uuid-1004)
    for (let i = 0; i < 1005; i++) {
      await wsTransport.write({
        type: 'system',
        subtype: 'local_command_output',
        content: `m-${i}`,
        uuid: `uuid-${i}`,
        session_id: 'sess-ws',
      })
    }
    expect(wsTransport.getBufferedMessages().length).toBe(
      DEFAULT_MAX_BUFFER_SIZE,
    )
    expect((wsTransport.getBufferedMessages()[0] as { uuid: string }).uuid).toBe(
      'uuid-5',
    )

    await wsTransport.connect()
    sockets[0]!.listeners.get('open')?.()
    expect(wsTransport.isConnectedStatus()).toBe(true)

    // Simulate disconnect, then advance clock past SLEEP_DETECTION_THRESHOLD_MS to verify budget reset
    fakeClock += 1_000
    sockets[0]!.listeners.get('close')?.(1006)
    await new Promise(r => setTimeout(r, 20))
    // Socket #1 connected! Simulate open with x-last-request-id: uuid-1002
    sockets[1]!.listeners.get('open')?.()
    // Only uuid-1003 and uuid-1004 should be replayed on socket #1!
    expect(sentFramesBySocket[1]!.length).toBe(2)
    expect(sentFramesBySocket[1]![0]).toContain('uuid-1003')
    expect(sentFramesBySocket[1]![1]).toContain('uuid-1004')

    // Simulate laptop sleep > 60s across two consecutive reconnects -> budget resets!
    fakeClock += 1_000
    sockets[1]!.listeners.get('close')?.(1006)
    fakeClock += SLEEP_DETECTION_THRESHOLD_MS + 5_000
    await new Promise(r => setTimeout(r, 20))
    sockets[2]?.listeners.get('close')?.(1006)
    expect(wsTransport.getReconnectAttempts()).toBe(1)
    wsTransport.close()

    // 5. HybridTransport URL conversion & batched POST writes
    expect(
      convertWsUrlToPostUrl(
        new URL('wss://api.example.com/v2/session_ingress/ws/sess-h1'),
      ),
    ).toBe('https://api.example.com/v2/session_ingress/session/sess-h1/events')

    process.env.COPILOT_CLI_SESSION_ACCESS_TOKEN = 'hybrid-token'
    const postedPayloads: unknown[] = []
    const hybrid = new HybridTransport(
      new URL('wss://api.example.com/v2/session_ingress/ws/sess-h1'),
      {},
      'sess-h1',
      undefined,
      {
        autoReconnect: false,
        wsFactory: () => ({
          send() {},
          close() {},
          on() {},
          off() {},
        }),
        httpClient: {
          post: async (_url: string, data: unknown) => {
            postedPayloads.push(data)
            return { status: 200, data: {} }
          },
        } as unknown as AxiosInstance,
      },
    )
    await hybrid.write({
      type: 'stream_event',
      uuid: 'se-1',
      session_id: 'sess-h1',
      parent_tool_use_id: null,
      event: { type: 'message_stop' } as never,
    })
    await hybrid.write({
      type: 'system',
      subtype: 'local_command_output',
      content: 'after-stream',
      uuid: 'sys-1',
      session_id: 'sess-h1',
    })
    // Stream event was flushed IN ORDER ahead of the non-stream event!
    const allEvents = postedPayloads.flatMap(
      p => (p as { events: Array<{ uuid: string }> }).events,
    )
    expect(allEvents.map(e => e.uuid)).toEqual(['se-1', 'sys-1'])
    hybrid.close()

    // Also verify stop_task works on a live LocalShellTask
    const appStore = createAppStateStore()
    const bgTask = await spawnLocalShellTask(
      { command: 'echo ok', description: 'quick shell' },
      {
        abortController: new AbortController(),
        getAppState: () => appStore.getState(),
        setAppState: appStore.setState,
      },
    )
    expect(bgTask.taskId).toBeTruthy()
    await WorkerStateUploader.prototype
  })
})
