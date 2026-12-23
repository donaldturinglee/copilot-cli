import type {
  BetaMessageParam,
  BetaToolUnion,
} from '@anthropic-ai/sdk/resources/beta/messages/messages.mjs'
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import {
  executeExternalWebSearch,
  filterHitsByDomainRules,
  setWebSearchBackendForTesting,
  unwrapDuckDuckGoUrl,
} from '../../src/services/search/web_search_backends.js'
import {
  countMessagesTokensWithApi,
  countTokensWithGeminiApi,
  estimateMultiVendorMessagesTokens,
} from '../../src/services/token_estimation.js'
import { connectVoiceStream } from '../../src/services/voice_stream_stt.js'
import { encodePcm16ToWav } from '../../src/services/voice_stt_providers.js'
import { getDefaultAppState } from '../../src/state/app_state_store.js'
import type { ToolUseContext } from '../../src/tool.js'
import { WebSearchTool } from '../../src/tools/web_search_tool/web_search_tool.js'
import type { WebSearchProgress } from '../../src/types/tools.js'
import { resetProviderOverridesForTesting } from '../../src/utilities/model/providers.js'

const MANAGED_ENV_KEYS = [
  'COPILOT_CLI_PROVIDER',
  'COPILOT_CLI_API_BASE_URL',
  'COPILOT_CLI_API_KEY',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'OPENAI_API_KEY',
  'OPENAI_BASE_URL',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'GEMINI_BASE_URL',
  'OLLAMA_BASE_URL',
  'OLLAMA_HOST',
  'TAVILY_API_KEY',
  'COPILOT_CLI_TAVILY_URL',
  'BRAVE_SEARCH_API_KEY',
  'COPILOT_CLI_BRAVE_SEARCH_URL',
  'COPILOT_CLI_DDG_SEARCH_URL',
  'COPILOT_CLI_DISABLE_GEMINI_GROUNDING',
  'COPILOT_CLI_STT_BASE_URL',
  'COPILOT_CLI_STT_API_KEY',
  'COPILOT_CLI_STT_MODEL',
  'VCR_ENABLED',
  'VCR_RECORD',
] as const

function createWebSearchContext(mainLoopModel: string): ToolUseContext {
  let state = getDefaultAppState()
  return {
    abortController: new AbortController(),
    messages: [],
    getAppState: () => state,
    setAppState: updater => {
      state = updater(state)
    },
    options: {
      mainLoopModel,
      tools: [],
    },
  }
}

describe('Phase 15 Unit: Multi-Backend WebSearch, Multi-Vendor Token Counting & HTTP/Local Voice STT', () => {
  const savedEnv = new Map<string, string | undefined>()
  const servers: Array<{ stop: (closeActiveConnections?: boolean) => void }> =
    []

  function startServer(
    handler: (req: Request) => Response | Promise<Response>,
  ): string {
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: handler,
    })
    servers.push(server)
    return `http://127.0.0.1:${server.port}`
  }

  beforeEach(() => {
    savedEnv.clear()
    for (const key of MANAGED_ENV_KEYS) {
      savedEnv.set(key, process.env[key])
      delete process.env[key]
    }
    resetProviderOverridesForTesting()
    setWebSearchBackendForTesting(null)
  })

  afterEach(() => {
    while (servers.length > 0) {
      const srv = servers.pop()
      srv?.stop(true)
    }
    setWebSearchBackendForTesting(null)
    resetProviderOverridesForTesting()
    for (const [key, val] of savedEnv.entries()) {
      if (val === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = val
      }
    }
  })

  test('WebSearchTool & executeExternalWebSearch work with Tavily REST, Brave Search REST, and custom test backend', async () => {
    const capturedTavily: { payload: Record<string, unknown> | null } = {
      payload: null,
    }
    const tavilyUrl = startServer(async req => {
      capturedTavily.payload = (await req.json()) as Record<string, unknown>
      return Response.json({
        answer: 'Bun 1.2 includes built-in S3 and Postgres clients.',
        results: [
          {
            title: 'Bun 1.2 Release Notes',
            url: 'https://bun.sh/blog/bun-v1.2',
            content: 'Fast all-in-one JavaScript runtime release.',
          },
          {
            title: 'Unrelated Domain',
            url: 'https://other.example.com/bun',
            content: 'Should be filtered out by allowedDomains.',
          },
        ],
      })
    })

    process.env.COPILOT_CLI_PROVIDER = 'openai'
    process.env.TAVILY_API_KEY = 'tvly-test-key'
    process.env.COPILOT_CLI_TAVILY_URL = `${tavilyUrl}/search`

    const progressEvents: WebSearchProgress[] = []
    const ctx = createWebSearchContext('gpt-4.1')
    const callRes = await WebSearchTool.call(
      {
        query: 'bun 1.2 release notes',
        allowed_domains: ['bun.sh'],
      },
      ctx,
      undefined,
      undefined,
      evt => progressEvents.push(evt.data),
    )

    expect(capturedTavily.payload).not.toBeNull()
    expect(capturedTavily.payload?.['api_key']).toBe('tvly-test-key')
    expect(capturedTavily.payload?.['query']).toBe('bun 1.2 release notes')
    expect(capturedTavily.payload?.['include_answer']).toBe(true)
    expect(capturedTavily.payload?.['include_domains']).toEqual(['bun.sh'])

    expect(progressEvents).toEqual([
      { type: 'query_update', query: 'bun 1.2 release notes' },
      {
        type: 'search_results_received',
        resultCount: 1,
        query: 'bun 1.2 release notes',
      },
    ])

    expect(callRes.data.results).toEqual([
      {
        tool_use_id: 'web_search_ext',
        content: [
          {
            title: 'Bun 1.2 Release Notes',
            url: 'https://bun.sh/blog/bun-v1.2',
          },
        ],
      },
      'Bun 1.2 includes built-in S3 and Postgres clients.',
    ])

    // Brave Search REST mock server when Tavily key is unset
    delete process.env.TAVILY_API_KEY
    const capturedBrave = { token: '', query: '', count: '' }
    const braveUrl = startServer(req => {
      const parsed = new URL(req.url)
      capturedBrave.token = req.headers.get('x-subscription-token') ?? ''
      capturedBrave.query = parsed.searchParams.get('q') ?? ''
      capturedBrave.count = parsed.searchParams.get('count') ?? ''
      return Response.json({
        web: {
          results: [
            {
              title: 'MDN Fetch API',
              url: 'https://developer.mozilla.org/en-US/docs/Web/API/Fetch_API',
              description: 'The Fetch API provides a JavaScript interface.',
            },
            {
              title: 'Blocked Mirror',
              url: 'https://mirror.w3schools.com/fetch',
              description: 'Blocked domain hit.',
            },
          ],
        },
      })
    })
    process.env.BRAVE_SEARCH_API_KEY = 'brave-sub-tok'
    process.env.COPILOT_CLI_BRAVE_SEARCH_URL = `${braveUrl}/res/v1/web/search`

    const braveRes = await executeExternalWebSearch({
      query: 'mdn fetch api',
      blockedDomains: ['w3schools.com'],
      maxResults: 4,
    })
    expect(braveRes.backend).toBe('brave')
    expect(capturedBrave.token).toBe('brave-sub-tok')
    expect(capturedBrave.query).toBe('mdn fetch api')
    expect(capturedBrave.count).toBe('4')
    expect(braveRes.hits).toEqual([
      {
        title: 'MDN Fetch API',
        url: 'https://developer.mozilla.org/en-US/docs/Web/API/Fetch_API',
        snippet: 'The Fetch API provides a JavaScript interface.',
      },
    ])

    // Custom test search backend overrides even when provider is firstParty
    process.env.COPILOT_CLI_PROVIDER = 'firstParty'
    setWebSearchBackendForTesting(async params => ({
      backend: 'custom',
      hits: [{ title: `Custom: ${params.query}`, url: 'https://example.org/q' }],
      synthesizedAnswer: 'Custom deterministic synthesis.',
    }))
    const firstPartyCtx = createWebSearchContext('claude-sonnet-4-6')
    const customCall = await WebSearchTool.call(
      { query: 'deterministic query' },
      firstPartyCtx,
      undefined,
      undefined,
    )
    expect(customCall.data.results).toEqual([
      {
        tool_use_id: 'web_search_ext',
        content: [
          { title: 'Custom: deterministic query', url: 'https://example.org/q' },
        ],
      },
      'Custom deterministic synthesis.',
    ])
  })

  test('executeExternalWebSearch uses Gemini Native Grounding and falls back gracefully to DuckDuckGo HTML on failure', async () => {
    let geminiCalls = 0
    let failGemini = false
    let receivedGeminiKey = ''
    let receivedGeminiTools: unknown = null

    const geminiBase = startServer(async req => {
      geminiCalls += 1
      receivedGeminiKey = req.headers.get('x-goog-api-key') ?? ''
      const body = (await req.json()) as Record<string, unknown>
      receivedGeminiTools = body.tools
      if (failGemini) {
        return new Response('Grounding quota exceeded', { status: 429 })
      }
      return Response.json({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: 'TypeScript 5.8 adds granular checks for branches in return expressions.',
                },
              ],
            },
            groundingMetadata: {
              groundingChunks: [
                {
                  web: {
                    uri: 'https://devblogs.microsoft.com/typescript/announcing-typescript-5-8/',
                    title: 'Announcing TypeScript 5.8',
                  },
                },
                {
                  web: {
                    uri: 'https://ads.tracker.example.org/ts58',
                    title: 'Blocked Tracker',
                  },
                },
              ],
            },
          },
        ],
      })
    })

    const ddgBase = startServer(() => {
      const html = `
        <html><body>
          <div class="result">
            <a class="result__a" href="//duckduckgo.com/l/?kh=-1&amp;uddg=https%3A%2F%2Fwww.typescriptlang.org%2Fdocs%2F&amp;rut=abc">TypeScript <b>Official</b> &amp; Docs</a>
            <a class="result__snippet">Learn TypeScript &quot;types&quot; and &#x27;generics&#x27;.</a>
          </div>
        </body></html>
      `
      return new Response(html, {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      })
    })

    process.env.COPILOT_CLI_PROVIDER = 'gemini'
    process.env.GEMINI_API_KEY = 'gem-grounding-key'
    process.env.GEMINI_BASE_URL = geminiBase
    process.env.COPILOT_CLI_DDG_SEARCH_URL = `${ddgBase}/html/`

    // 1. Gemini Grounding succeeds
    const grounded = await executeExternalWebSearch({
      query: 'TypeScript 5.8 features',
      model: 'gemini:gemini-2.5-flash',
      blockedDomains: ['tracker.example.org'],
    })
    expect(geminiCalls).toBe(1)
    expect(receivedGeminiKey).toBe('gem-grounding-key')
    expect(receivedGeminiTools).toEqual([{ googleSearch: {} }])
    expect(grounded.backend).toBe('gemini_grounding')
    expect(grounded.synthesizedAnswer).toContain('TypeScript 5.8')
    expect(grounded.hits).toEqual([
      {
        title: 'Announcing TypeScript 5.8',
        url: 'https://devblogs.microsoft.com/typescript/announcing-typescript-5-8/',
      },
    ])

    // 2. Gemini Grounding fails -> falls through cleanly to DuckDuckGo HTML
    failGemini = true
    const fallbackRes = await executeExternalWebSearch({
      query: 'TypeScript docs',
      model: 'gemini-2.5-flash',
    })
    expect(geminiCalls).toBe(2)
    expect(fallbackRes.backend).toBe('duckduckgo')
    expect(fallbackRes.hits).toEqual([
      {
        title: 'TypeScript Official & Docs',
        url: 'https://www.typescriptlang.org/docs/',
        snippet: 'Learn TypeScript "types" and \'generics\'.',
      },
    ])
  })

  test('Keyless DuckDuckGo HTML backend unwraps uddg redirects, enforces subdomain filters, and synthesizes via active model or markdown fallback', async () => {
    expect(
      unwrapDuckDuckGoUrl(
        '//duckduckgo.com/l/?uddg=https%3A%2F%2Fdocs.python.org%2F3%2Flibrary%2Fasyncio.html&amp;rut=99',
      ),
    ).toBe('https://docs.python.org/3/library/asyncio.html')

    const sampleHits = [
      { title: 'Asyncio', url: 'https://docs.python.org/3/library/asyncio.html' },
      { title: 'Fake Python', url: 'https://notpython.org/asyncio' },
      { title: 'Sub Blocked', url: 'https://legacy.docs.python.org/2/' },
    ]
    expect(filterHitsByDomainRules(sampleHits, ['PYTHON.ORG'])).toEqual([
      { title: 'Asyncio', url: 'https://docs.python.org/3/library/asyncio.html' },
      { title: 'Sub Blocked', url: 'https://legacy.docs.python.org/2/' },
    ])
    expect(
      filterHitsByDomainRules(sampleHits, undefined, ['legacy.docs.python.org', 'notpython.org']),
    ).toEqual([
      { title: 'Asyncio', url: 'https://docs.python.org/3/library/asyncio.html' },
    ])

    let ddgQuery = ''
    const ddgBase = startServer(req => {
      const u = new URL(req.url)
      ddgQuery = u.searchParams.get('q') ?? ''
      const html = `
        <table>
          <tr>
            <td>
              <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fdocs.python.org%2F3%2Flibrary%2Fasyncio.html">Python <b>asyncio</b> &#39;event&#39; loop</a>
            </td>
          </tr>
          <tr>
            <td class="result-snippet">Async I/O &lt;coroutine&gt; &amp; task scheduling in Python 3.</td>
          </tr>
          <tr>
            <td>
              <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fspam.bad.org%2Fpython">Spam Site</a>
            </td>
          </tr>
          <tr>
            <td class="result-snippet">Should be excluded.</td>
          </tr>
        </table>
      `
      return new Response(html, {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      })
    })

    // Mock OpenAI SSE server to verify active-model grounded synthesis
    const openAiBase = startServer(() => {
      const sse = [
        'data: {"id":"chatcmpl_ws","object":"chat.completion.chunk","model":"gpt-4.1-mini","choices":[{"index":0,"delta":{"role":"assistant","content":"Python `asyncio` provides coroutine-based concurrency ([asyncio docs](https://docs.python.org/3/library/asyncio.html))."},"finish_reason":null}]}',
        'data: {"id":"chatcmpl_ws","object":"chat.completion.chunk","model":"gpt-4.1-mini","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":40,"completion_tokens":18}}',
        'data: [DONE]',
        '',
      ].join('\n\n')
      return new Response(sse, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      })
    })

    process.env.COPILOT_CLI_DDG_SEARCH_URL = `${ddgBase}/html/`
    process.env.COPILOT_CLI_PROVIDER = 'openai'
    process.env.OPENAI_API_KEY = 'sk-test-openai'
    process.env.OPENAI_BASE_URL = `${openAiBase}/v1`

    const openAiCtx = createWebSearchContext('gpt-4.1-mini')
    const synthesizedOut = await WebSearchTool.call(
      {
        query: 'python asyncio event loop',
        allowed_domains: ['python.org'],
      },
      openAiCtx,
      undefined,
      undefined,
    )
    expect(ddgQuery).toBe('python asyncio event loop')
    expect(synthesizedOut.data.results[0]).toEqual({
      tool_use_id: 'web_search_ext',
      content: [
        {
          title: "Python asyncio 'event' loop",
          url: 'https://docs.python.org/3/library/asyncio.html',
        },
      ],
    })
    expect(synthesizedOut.data.results[1]).toContain(
      'https://docs.python.org/3/library/asyncio.html',
    )

    // Keyless isolated test without OpenAI API key -> cleanly formats markdown summary without crashing
    delete process.env.OPENAI_API_KEY
    const keylessOut = await WebSearchTool.call(
      {
        query: 'python asyncio event loop',
        blocked_domains: ['bad.org'],
      },
      openAiCtx,
      undefined,
      undefined,
    )
    expect(keylessOut.data.results.length).toBe(2)
    expect(String(keylessOut.data.results[1])).toContain(
      "[Python asyncio 'event' loop](https://docs.python.org/3/library/asyncio.html)",
    )
    expect(String(keylessOut.data.results[1])).toContain(
      'Async I/O <coroutine> & task scheduling in Python 3.',
    )
  })

  test('countMessagesTokensWithApi routes Gemini to :countTokens REST and uses zero-egress multi-script BPE estimation for OpenAI & Ollama', async () => {
    let geminiCountCalls = 0
    let receivedCountPath = ''
    let receivedCountHeader = ''
    let receivedCountBody: Record<string, unknown> | null = null

    const geminiBase = startServer(async req => {
      geminiCountCalls += 1
      receivedCountPath = new URL(req.url).pathname
      receivedCountHeader = req.headers.get('x-goog-api-key') ?? ''
      receivedCountBody = (await req.json()) as Record<string, unknown>
      return Response.json({ totalTokens: 412 })
    })

    const messages: BetaMessageParam[] = [
      {
        role: 'user',
        content: 'Explain TypeScript generics in English and 中文示例说明。',
      },
    ]
    const tools: BetaToolUnion[] = [
      {
        name: 'Read',
        description: 'Read a file from disk',
        input_schema: {
          type: 'object',
          properties: {
            file_path: { type: 'string' },
          },
          required: ['file_path'],
        },
      },
    ]

    // 1. Gemini native :countTokens endpoint
    process.env.COPILOT_CLI_PROVIDER = 'gemini'
    process.env.GEMINI_API_KEY = 'gem-count-key'
    process.env.GEMINI_BASE_URL = `${geminiBase}/v1beta`

    const geminiTokens = await countMessagesTokensWithApi(
      messages,
      tools,
      'gemini:gemini-2.5-flash',
    )
    expect(geminiTokens).toBe(412)
    expect(geminiCountCalls).toBe(1)
    expect(receivedCountPath).toBe(
      '/v1beta/models/gemini-2.5-flash:countTokens',
    )
    expect(receivedCountHeader).toBe('gem-count-key')
    expect(receivedCountBody).not.toBeNull()
    expect(Array.isArray(receivedCountBody!['contents'])).toBe(true)
    expect(Array.isArray(receivedCountBody!['tools'])).toBe(true)
    expect(receivedCountBody!['generationConfig']).toBeUndefined()

    // Direct helper returns null when GEMINI_API_KEY is unset, and countMessagesTokensWithApi falls back to heuristic
    delete process.env.GEMINI_API_KEY
    expect(
      await countTokensWithGeminiApi(messages, tools, 'gemini-2.5-flash'),
    ).toBeNull()
    const fallbackGeminiTokens = await countMessagesTokensWithApi(
      messages,
      tools,
      'gemini-2.5-flash',
    )
    expect(fallbackGeminiTokens).toBe(
      estimateMultiVendorMessagesTokens(messages, tools),
    )

    // 2. Zero-egress offline heuristic for OpenAI and Ollama (CJK + ASCII + tools)
    const asciiOnly: BetaMessageParam[] = [
      { role: 'user', content: 'abcdefghij' },
    ]
    const cjkOnly: BetaMessageParam[] = [
      { role: 'user', content: '你好世界这是一个测试' },
    ]
    const asciiEstimate = estimateMultiVendorMessagesTokens(asciiOnly)
    const cjkEstimate = estimateMultiVendorMessagesTokens(cjkOnly)
    // 10 CJK chars (~15 tokens + 4 framing = 19) > 10 ASCII chars (~3 tokens + 4 framing = 7)
    expect(cjkEstimate).toBeGreaterThan(asciiEstimate)
    expect(
      estimateMultiVendorMessagesTokens(messages, tools),
    ).toBeGreaterThan(estimateMultiVendorMessagesTokens(messages, []))

    process.env.COPILOT_CLI_PROVIDER = 'openai'
    const openAiCount = await countMessagesTokensWithApi(
      messages,
      tools,
      'gpt-4.1',
    )
    expect(openAiCount).toBe(
      estimateMultiVendorMessagesTokens(messages, tools),
    )

    process.env.COPILOT_CLI_PROVIDER = 'ollama'
    const ollamaCount = await countMessagesTokensWithApi(
      messages,
      tools,
      'ollama:qwen2.5-coder:7b',
    )
    expect(ollamaCount).toBe(
      estimateMultiVendorMessagesTokens(messages, tools),
    )
    // Confirm no extra network calls were triggered
    expect(geminiCountCalls).toBe(1)
  })

  test('encodePcm16ToWav writes valid 44-byte RIFF header and connectVoiceStream transcribes via OpenAI & keyless local Whisper HTTP STT', async () => {
    // 1. Validate 44-byte RIFF/WAVE PCM16 LE header
    const pcmChunkA = Buffer.alloc(320)
    pcmChunkA.writeInt16LE(12345, 0)
    const pcmChunkB = Buffer.alloc(180)
    pcmChunkB.writeInt16LE(-9876, 2)

    const wav = encodePcm16ToWav(pcmChunkA, 16_000, 1)
    expect(wav.byteLength).toBe(44 + 320)
    expect(wav.toString('ascii', 0, 4)).toBe('RIFF')
    expect(wav.readUInt32LE(4)).toBe(36 + 320)
    expect(wav.toString('ascii', 8, 12)).toBe('WAVE')
    expect(wav.toString('ascii', 12, 16)).toBe('fmt ')
    expect(wav.readUInt32LE(16)).toBe(16)
    expect(wav.readUInt16LE(20)).toBe(1)
    expect(wav.readUInt16LE(22)).toBe(1)
    expect(wav.readUInt32LE(24)).toBe(16_000)
    expect(wav.readUInt32LE(28)).toBe(32_000)
    expect(wav.readUInt16LE(32)).toBe(2)
    expect(wav.readUInt16LE(34)).toBe(16)
    expect(wav.toString('ascii', 36, 40)).toBe('data')
    expect(wav.readUInt32LE(40)).toBe(320)
    expect(wav.readInt16LE(44)).toBe(12345)

    // 2. OpenAI /v1/audio/transcriptions fallback without claude.ai OAuth tokens
    const capturedStt: {
      authHeader: string | null
      modelField: string
      languageField: string
      promptField: string
      uploadedWavBytes: Buffer
      path: string
      shouldFail: boolean
    } = {
      authHeader: null,
      modelField: '',
      languageField: '',
      promptField: '',
      uploadedWavBytes: Buffer.alloc(0),
      path: '',
      shouldFail: false,
    }

    const sttServerUrl = startServer(async req => {
      capturedStt.path = new URL(req.url).pathname
      capturedStt.authHeader = req.headers.get('authorization')
      if (capturedStt.shouldFail) {
        return new Response('Whisper backend error', { status: 500 })
      }
      const form = await req.formData()
      capturedStt.modelField = String(form.get('model') ?? '')
      capturedStt.languageField = String(form.get('language') ?? '')
      capturedStt.promptField = String(form.get('prompt') ?? '')
      const fileEntry = form.get('file')
      if (fileEntry instanceof Blob) {
        capturedStt.uploadedWavBytes = Buffer.from(
          await fileEntry.arrayBuffer(),
        )
      }
      return Response.json({ text: '  run multi vendor unit tests  ' })
    })

    process.env.COPILOT_CLI_PROVIDER = 'openai'
    process.env.OPENAI_API_KEY = 'sk-openai-stt'
    process.env.OPENAI_BASE_URL = `${sttServerUrl}/v1`

    let readyFired = false
    let closedCount = 0
    const transcripts: Array<{ text: string; isFinal: boolean }> = []
    const errors: string[] = []

    const conn = await connectVoiceStream(
      {
        onReady: c => {
          readyFired = c.isConnected()
        },
        onTranscript: (text, isFinal) => transcripts.push({ text, isFinal }),
        onError: err => errors.push(err),
        onClose: () => {
          closedCount += 1
        },
      },
      {
        language: 'en',
        keyterms: ['Copilot CLI', 'Whisper'],
      },
    )

    expect(conn).not.toBeNull()
    expect(readyFired).toBe(true)
    expect(conn!.isConnected()).toBe(true)

    conn!.send(pcmChunkA)
    conn!.send(pcmChunkB)
    const finSource = await conn!.finalize()

    expect(finSource).toBe('post_closestream_endpoint')
    expect(conn!.isConnected()).toBe(false)
    expect(capturedStt.path).toBe('/v1/audio/transcriptions')
    expect(capturedStt.authHeader).toBe('Bearer sk-openai-stt')
    expect(capturedStt.modelField).toBe('whisper-1')
    expect(capturedStt.languageField).toBe('en')
    expect(capturedStt.promptField).toBe('Copilot CLI, Whisper')
    expect(capturedStt.uploadedWavBytes.toString('ascii', 0, 4)).toBe('RIFF')
    expect(capturedStt.uploadedWavBytes.readUInt32LE(40)).toBe(500)
    expect(transcripts).toEqual([
      { text: 'run multi vendor unit tests', isFinal: true },
    ])
    expect(errors).toEqual([])
    expect(closedCount).toBe(1)

    // 3. Keyless local Whisper server via COPILOT_CLI_STT_BASE_URL (zero API keys!)
    delete process.env.OPENAI_API_KEY
    delete process.env.OPENAI_BASE_URL
    process.env.COPILOT_CLI_PROVIDER = 'ollama'
    process.env.COPILOT_CLI_STT_BASE_URL = `${sttServerUrl}/v1`
    process.env.COPILOT_CLI_STT_MODEL = 'faster-whisper-base'

    const localTranscripts: Array<{ text: string; isFinal: boolean }> = []
    const localConn = await connectVoiceStream({
      onTranscript: (text, isFinal) =>
        localTranscripts.push({ text, isFinal }),
      onError: err => errors.push(err),
      onClose: () => {},
    })
    expect(localConn).not.toBeNull()
    localConn!.send(pcmChunkA)
    expect(await localConn!.finalize()).toBe('post_closestream_endpoint')
    expect(capturedStt.authHeader).toBeNull()
    expect(capturedStt.modelField).toBe('faster-whisper-base')
    expect(localTranscripts).toEqual([
      { text: 'run multi vendor unit tests', isFinal: true },
    ])

    // 4. HTTP error invokes onError and resolves 'ws_close'
    capturedStt.shouldFail = true
    const errList: string[] = []
    const failingConn = await connectVoiceStream({
      onTranscript: () => {},
      onError: err => errList.push(err),
      onClose: () => {},
    })
    failingConn!.send(pcmChunkA)
    expect(await failingConn!.finalize()).toBe('ws_close')
    expect(errList.length).toBe(1)
    expect(errList[0]).toContain('500')
  })
})
