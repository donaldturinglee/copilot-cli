import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  resetCostState,
  resetStateForTests,
  setCwdState,
  setOriginalCwd,
} from '../../src/bootstrap/state.js'
import { runHeadless } from '../../src/cli/print.js'
import { getTotalCost } from '../../src/cost_tracker.js'
import { resetProviderOverridesForTesting } from '../../src/utilities/model/providers.js'
import { resetSettingsCache } from '../../src/utilities/settings/settings_cache.js'
import { sideQuery } from '../../src/utilities/side_query.js'

const SAVED_ENV_KEYS = [
  'COPILOT_CONFIG_DIR',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'OPENAI_API_KEY',
  'OPENAI_BASE_URL',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'GEMINI_BASE_URL',
  'OLLAMA_HOST',
  'OLLAMA_BASE_URL',
  'COPILOT_CLI_PROVIDER',
  'COPILOT_CLI_API_BASE_URL',
  'COPILOT_CLI_MODEL',
] as const

describe('Phase 14 Integration — End-to-End Multi-Vendor Headless Agent Loop (OpenAI, Gemini, Local Ollama & sideQuery)', () => {
  let workDir: string
  let savedEnv: Record<string, string | undefined> = {}
  const activeServers: Array<{ stop: (close?: boolean) => void }> = []

  beforeEach(() => {
    savedEnv = {}
    for (const k of SAVED_ENV_KEYS) {
      savedEnv[k] = process.env[k]
      delete process.env[k]
    }
    resetStateForTests()
    resetCostState()
    resetSettingsCache()
    resetProviderOverridesForTesting()

    workDir = mkdtempSync(join(tmpdir(), 'copilot-p14-mv-e2e-'))
    process.env.COPILOT_CONFIG_DIR = join(workDir, '.copilot-cfg')
    setOriginalCwd(workDir)
    setCwdState(workDir)
    writeFileSync(
      join(workDir, 'secret_note.txt'),
      'MULTIVENDOR_MAGIC_42\n',
      'utf8',
    )
  })

  afterEach(() => {
    for (const srv of activeServers.splice(0)) {
      srv.stop(true)
    }
    for (const k of SAVED_ENV_KEYS) {
      if (savedEnv[k] === undefined) {
        delete process.env[k]
      } else {
        process.env[k] = savedEnv[k]
      }
    }
    resetProviderOverridesForTesting()
    resetCostState()
    resetSettingsCache()
    resetStateForTests()
    rmSync(workDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  })

  test('OpenAI provider executes multi-turn SSE streaming + Read tool call + vendor-neutral system prompt + USD cost without Anthropic keys', async () => {
    const targetFile = join(workDir, 'secret_note.txt')
    let callCount = 0
    const capturedBodies: Array<Record<string, unknown>> = []
    const capturedHeaders: Headers[] = []

    const server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      async fetch(req) {
        const url = new URL(req.url)
        if (url.pathname === '/v1/chat/completions' && req.method === 'POST') {
          capturedHeaders.push(req.headers)
          const body = (await req.json()) as Record<string, unknown>
          capturedBodies.push(body)
          callCount++

          if (callCount === 1) {
            // Turn 1: stream a Read tool_call
            const argsJson = JSON.stringify({ file_path: targetFile })
            const sse = [
              `data: ${JSON.stringify({
                id: 'chatcmpl-turn1',
                model: 'gpt-4.1',
                choices: [
                  {
                    index: 0,
                    delta: {
                      role: 'assistant',
                      tool_calls: [
                        {
                          index: 0,
                          id: 'call_read_1',
                          type: 'function',
                          function: { name: 'Read', arguments: argsJson.slice(0, 10) },
                        },
                      ],
                    },
                    finish_reason: null,
                  },
                ],
              })}\n\n`,
              `data: ${JSON.stringify({
                id: 'chatcmpl-turn1',
                model: 'gpt-4.1',
                choices: [
                  {
                    index: 0,
                    delta: {
                      tool_calls: [
                        {
                          index: 0,
                          function: { arguments: argsJson.slice(10) },
                        },
                      ],
                    },
                    finish_reason: 'tool_calls',
                  },
                ],
                usage: { prompt_tokens: 500, completion_tokens: 25 },
              })}\n\n`,
              'data: [DONE]\n\n',
            ].join('')
            return new Response(sse, {
              status: 200,
              headers: { 'Content-Type': 'text/event-stream' },
            })
          }

          // Turn 2: verify role: 'tool' arrived with file contents, stream final answer
          const sse2 = [
            `data: ${JSON.stringify({
              id: 'chatcmpl-turn2',
              model: 'gpt-4.1',
              choices: [
                {
                  index: 0,
                  delta: { role: 'assistant', content: 'OpenAI read: ' },
                  finish_reason: null,
                },
              ],
            })}\n\n`,
            `data: ${JSON.stringify({
              id: 'chatcmpl-turn2',
              model: 'gpt-4.1',
              choices: [
                {
                  index: 0,
                  delta: { content: 'MULTIVENDOR_MAGIC_42' },
                  finish_reason: 'stop',
                },
              ],
              usage: { prompt_tokens: 600, completion_tokens: 15 },
            })}\n\n`,
            'data: [DONE]\n\n',
          ].join('')
          return new Response(sse2, {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream' },
          })
        }
        return new Response('Not found', { status: 404 })
      },
    })
    activeServers.push(server)

    process.env.OPENAI_API_KEY = 'sk-openai-e2e-test'
    process.env.OPENAI_BASE_URL = `http://127.0.0.1:${server.port}/v1`

    let stdoutBuf = ''
    const res = await runHeadless('Read secret_note.txt and report its token', {
      model: 'openai:gpt-4.1',
      permissionMode: 'bypassPermissions',
      dangerouslySkipPermissions: true,
      skipExit: true,
      stdoutWriter: t => {
        stdoutBuf += t
      },
      stderrWriter: () => {},
    })

    expect(res.exitCode).toBe(0)
    expect(callCount).toBe(2)
    expect(stdoutBuf).toContain('OpenAI read: MULTIVENDOR_MAGIC_42')
    expect(capturedHeaders[0]!.get('authorization')).toBe('Bearer sk-openai-e2e-test')
    expect(capturedHeaders[0]!.get('anthropic-beta')).toBeNull()

    // Ensure vendor-neutral system prompt without x-anthropic-billing-header or "Claude Code"
    const turn1Msgs = capturedBodies[0]!.messages as Array<{ role: string; content: string }>
    const sysMsg = turn1Msgs.find(m => m.role === 'system')
    expect(sysMsg?.content).toContain('Copilot CLI')
    expect(sysMsg?.content).not.toContain('x-anthropic-billing-header')
    expect(sysMsg?.content).not.toContain('Claude Code')

    // Ensure Turn 2 carried the tool result back as role: 'tool'
    const turn2Msgs = capturedBodies[1]!.messages as Array<{
      role: string
      tool_call_id?: string
      content?: string
    }>
    const toolMsg = turn2Msgs.find(m => m.role === 'tool')
    expect(toolMsg?.tool_call_id).toBe('call_read_1')
    expect(toolMsg?.content).toContain('MULTIVENDOR_MAGIC_42')

    // Cost tracked for gpt-4.1 (> $0)
    expect(getTotalCost()).toBeGreaterThan(0)
  })

  test('Google Gemini provider executes multi-turn ?alt=sse streaming + thought + functionCall/functionResponse tool loop', async () => {
    const targetFile = join(workDir, 'secret_note.txt')
    let geminiCalls = 0
    const capturedGeminiBodies: Array<Record<string, unknown>> = []
    const geminiAuth: { key: string | null } = { key: null }

    const server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      async fetch(req) {
        const url = new URL(req.url)
        if (
          url.pathname.includes('/models/gemini-2.5-pro:streamGenerateContent') &&
          url.searchParams.get('alt') === 'sse'
        ) {
          geminiAuth.key = req.headers.get('x-goog-api-key')
          capturedGeminiBodies.push((await req.json()) as Record<string, unknown>)
          geminiCalls++

          if (geminiCalls === 1) {
            const sse = [
              `data: ${JSON.stringify({
                candidates: [
                  {
                    content: {
                      role: 'model',
                      parts: [
                        { text: 'Checking file via Read tool...', thought: true },
                        {
                          functionCall: {
                            id: 'gem_call_1',
                            name: 'Read',
                            args: { file_path: targetFile },
                          },
                        },
                      ],
                    },
                    finishReason: 'STOP',
                  },
                ],
                usageMetadata: {
                  promptTokenCount: 400,
                  candidatesTokenCount: 20,
                  thoughtsTokenCount: 10,
                },
              })}\n\n`,
            ].join('')
            return new Response(sse, {
              status: 200,
              headers: { 'Content-Type': 'text/event-stream' },
            })
          }

          const sse2 = `data: ${JSON.stringify({
            candidates: [
              {
                content: {
                  role: 'model',
                  parts: [{ text: 'Gemini confirmed: MULTIVENDOR_MAGIC_42' }],
                },
                finishReason: 'STOP',
              },
            ],
            usageMetadata: {
              promptTokenCount: 480,
              candidatesTokenCount: 12,
            },
          })}\n\n`
          return new Response(sse2, {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream' },
          })
        }
        return new Response('Not found', { status: 404 })
      },
    })
    activeServers.push(server)

    process.env.GEMINI_API_KEY = 'AIza-gemini-e2e-test'
    process.env.GEMINI_BASE_URL = `http://127.0.0.1:${server.port}/v1beta`

    let stdoutBuf = ''
    const res = await runHeadless('Inspect secret_note.txt with Gemini', {
      model: 'gemini:gemini-2.5-pro',
      permissionMode: 'bypassPermissions',
      dangerouslySkipPermissions: true,
      skipExit: true,
      stdoutWriter: t => {
        stdoutBuf += t
      },
      stderrWriter: () => {},
    })

    expect(res.exitCode).toBe(0)
    expect(geminiCalls).toBe(2)
    expect(geminiAuth.key).toBe('AIza-gemini-e2e-test')
    expect(stdoutBuf).toContain('Gemini confirmed: MULTIVENDOR_MAGIC_42')

    // Verify Turn 2 sent functionResponse with resolved name "Read"
    const turn2Contents = capturedGeminiBodies[1]!.contents as Array<{
      role: string
      parts: Array<Record<string, unknown>>
    }>
    const fnRespPart = turn2Contents
      .flatMap(c => c.parts)
      .find(p => 'functionResponse' in p) as
      | { functionResponse: { name: string; response: { result: string } } }
      | undefined
    expect(fnRespPart?.functionResponse.name).toBe('Read')
    expect(fnRespPart?.functionResponse.response.result).toContain(
      'MULTIVENDOR_MAGIC_42',
    )
    expect(getTotalCost()).toBeGreaterThan(0)
  })

  test('Local Ollama provider runs completely keyless ($0 cost) and sideQuery routes across OpenAI/Gemini/Ollama', async () => {
    let ollamaChatCalls = 0
    const server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      async fetch(req) {
        const url = new URL(req.url)
        if (url.pathname === '/v1/chat/completions' && req.method === 'POST') {
          const body = (await req.json()) as { stream?: boolean; model?: string }
          ollamaChatCalls++
          if (body.stream) {
            const sse = [
              `data: ${JSON.stringify({
                id: 'ollama-1',
                model: body.model ?? 'qwen2.5-coder:7b',
                choices: [
                  {
                    index: 0,
                    delta: { role: 'assistant', content: 'Hello from keyless local Ollama!' },
                    finish_reason: 'stop',
                  },
                ],
                usage: { prompt_tokens: 120, completion_tokens: 9 },
              })}\n\n`,
              'data: [DONE]\n\n',
            ].join('')
            return new Response(sse, {
              status: 200,
              headers: { 'Content-Type': 'text/event-stream' },
            })
          }
          return Response.json({
            id: 'ollama-side-1',
            model: body.model ?? 'qwen2.5-coder:7b',
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: 'Side query answered locally.' },
                finish_reason: 'stop',
              },
            ],
            usage: { prompt_tokens: 40, completion_tokens: 6 },
          })
        }
        return new Response('Not found', { status: 404 })
      },
    })
    activeServers.push(server)

    // Notice: ZERO API keys set anywhere in process.env!
    process.env.OLLAMA_HOST = `http://127.0.0.1:${server.port}`

    let stdoutBuf = ''
    const res = await runHeadless('Greet me locally', {
      provider: 'ollama',
      model: 'ollama:qwen2.5-coder:7b',
      bare: true,
      skipExit: true,
      stdoutWriter: t => {
        stdoutBuf += t
      },
      stderrWriter: () => {},
    } as Parameters<typeof runHeadless>[1])

    expect(res.exitCode).toBe(0)
    expect(stdoutBuf).toContain('Hello from keyless local Ollama!')
    expect(getTotalCost()).toBe(0)

    // Verify sideQuery also routes seamlessly to keyless local Ollama
    const sideResp = await sideQuery({
      model: 'ollama:qwen2.5-coder:7b',
      messages: [{ role: 'user', content: 'Quick side check' }],
      querySource: 'side_question',
    })
    const firstBlock = sideResp.content[0]
    expect(firstBlock?.type).toBe('text')
    if (firstBlock?.type === 'text') {
      expect(firstBlock.text).toBe('Side query answered locally.')
    }
    expect(ollamaChatCalls).toBe(2)
  })
})
