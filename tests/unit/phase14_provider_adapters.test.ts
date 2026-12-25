import { afterEach, describe, expect, test } from 'bun:test'
import { APIError, APIUserAbortError } from '../../src/types/llm_ir.js'
import type { BetaRawMessageStreamEvent } from '../../src/types/llm_ir.js'
import {
  GeminiProviderAdapter,
  getNonAnthropicProviderAdapter,
  getProviderDescriptor,
  isNonAnthropicProvider,
  isOpenAiReasoningModel,
  isVendorProviderId,
  LocalProviderAdapter,
  type NormalizedLlmRequest,
  OpenAiCompatibleProviderAdapter,
  PROVIDER_DESCRIPTORS,
  type ProviderEndpointConfig,
  parseSseStream,
  probeLocalProviderHealth,
  sanitizeJsonSchemaForGemini,
  sanitizeJsonSchemaForOpenAi,
  toGeminiRequestPayload,
  toOpenAiMessages,
} from '../../src/services/providers/index.js'

const activeServers: Array<ReturnType<typeof Bun.serve>> = []

function startTestServer(
  handler: (req: Request) => Response | Promise<Response>,
): { server: ReturnType<typeof Bun.serve>; origin: string } {
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: handler,
  })
  activeServers.push(server)
  return {
    server,
    origin: `http://127.0.0.1:${server.port}`,
  }
}

function createChunkedSseResponse(
  rawChunks: readonly string[],
  headers?: Record<string, string>,
): Response {
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      for (const chunk of rawChunks) {
        controller.enqueue(encoder.encode(chunk))
        await Promise.resolve()
      }
      controller.close()
    },
  })
  return new Response(stream, {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      ...headers,
    },
  })
}

async function collectStreamEvents(
  stream: AsyncIterable<BetaRawMessageStreamEvent>,
): Promise<BetaRawMessageStreamEvent[]> {
  const events: BetaRawMessageStreamEvent[] = []
  for await (const evt of stream) {
    events.push(evt)
  }
  return events
}

afterEach(() => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop()
    srv?.stop(true)
  }
})

describe('Phase 14 — Universal Multi-Vendor LLM Provider Adapters & Protocol Translators', () => {
  describe('SSE parser & error normalization', () => {
    test('parses arbitrary chunk splits, CRLF boundaries, multi-line data, comments, and stops on [DONE]', async () => {
      let readerCancelled = false
      const encoder = new TextEncoder()
      const fullPayload = [
        ': keepalive comment\r\n',
        'event: custom_evt\r',
        '\ndata: {"line":1,\r\n',
        'data: "text":"hello 🚀"}\r\n\r',
        '\ndata: {"second":true}\n\n',
        'data: [DONE]\n\n',
        'data: {"should_not_emit":true}\n\n',
      ]

      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const piece of fullPayload) {
            controller.enqueue(encoder.encode(piece))
          }
          controller.close()
        },
        cancel() {
          readerCancelled = true
        },
      })

      const parsed: Array<{ event?: string; data: string }> = []
      for await (const item of parseSseStream(stream)) {
        parsed.push(item)
      }

      expect(parsed).toEqual([
        {
          event: 'custom_evt',
          data: '{"line":1,\n"text":"hello 🚀"}',
        },
        {
          data: '{"second":true}',
        },
      ])
      expect(readerCancelled).toBe(true)
    })

    test('converts AbortSignal cancellation mid-stream into APIUserAbortError', async () => {
      const controller = new AbortController()
      const encoder = new TextEncoder()
      const stream = new ReadableStream<Uint8Array>({
        start(ctrl) {
          ctrl.enqueue(encoder.encode('data: {"step":1}\n\n'))
        },
      })

      const received: string[] = []
      let caughtError: unknown
      try {
        for await (const evt of parseSseStream(stream, controller.signal)) {
          received.push(evt.data)
          controller.abort()
        }
      } catch (err) {
        caughtError = err
      }

      expect(received).toEqual(['{"step":1}'])
      expect(caughtError).toBeInstanceOf(APIUserAbortError)
    })
  })

  describe('OpenAI Chat Completions Adapter & Message Translation', () => {
    test('translates multi-turn tool_result, images, and assistant tool_use without leaking reasoning_content', () => {
      const translated = toOpenAiMessages('You are a coding assistant.', [
        {
          role: 'user',
          content: 'Inspect src/index.ts',
        },
        {
          role: 'assistant',
          content: [
            {
              type: 'thinking',
              thinking: 'I should read src/index.ts first.',
              signature: 'sig_ignored',
            },
            {
              type: 'text',
              text: 'Reading the file now.',
            },
            {
              type: 'tool_use',
              id: 'call_read_1',
              name: 'read_file',
              input: { path: 'src/index.ts' },
            },
          ],
        },
        {
          role: 'user',
          content: [
            {
              type: 'text',
              text: 'Also inspect this screenshot.',
            },
            {
              type: 'tool_result',
              tool_use_id: 'call_read_1',
              content: [{ type: 'text', text: 'export const x = 42;' }],
            },
            {
              type: 'image',
              source: {
                type: 'base64',
                media_type: 'image/png',
                data: 'iVBORw0KGgo=',
              },
            },
          ],
        },
      ])

      expect(translated).toHaveLength(5)
      expect(translated[0]).toEqual({
        role: 'system',
        content: 'You are a coding assistant.',
      })
      expect(translated[1]).toEqual({
        role: 'user',
        content: 'Inspect src/index.ts',
      })
      expect(translated[2]).toEqual({
        role: 'assistant',
        content: 'Reading the file now.',
        tool_calls: [
          {
            id: 'call_read_1',
            type: 'function',
            function: {
              name: 'read_file',
              arguments: '{"path":"src/index.ts"}',
            },
          },
        ],
      })
      expect('reasoning_content' in (translated[2] as Record<string, unknown>)).toBe(
        false,
      )
      // tool_result MUST be extracted BEFORE remaining user text + image blocks
      expect(translated[3]).toEqual({
        role: 'tool',
        tool_call_id: 'call_read_1',
        content: 'export const x = 42;',
      })
      expect(translated[4]).toEqual({
        role: 'user',
        content: [
          { type: 'text', text: 'Also inspect this screenshot.' },
          {
            type: 'image_url',
            image_url: { url: 'data:image/png;base64,iVBORw0KGgo=' },
          },
        ],
      })
    })

    test('streams reasoning + text + multiple chunk-split tool_calls + cached token usage over real Bun.serve SSE', async () => {
      let capturedHeaders: Headers | undefined
      let capturedBody: Record<string, unknown> | undefined

      const { origin } = startTestServer(async req => {
        const url = new URL(req.url)
        if (req.method === 'POST' && url.pathname === '/v1/chat/completions') {
          capturedHeaders = req.headers
          capturedBody = (await req.json()) as Record<string, unknown>

          const sseChunks = [
            'data: {"id":"chatcmpl-stream-1","model":"gpt-4o-2025","choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}\n\n',
            'data: {"id":"chatcmpl-stream-1","model":"gpt-4o-2025","choices":[{"index":0,"delta":{"reasoning_content":"Analyzing "},"finish_reason":null}]}\n\n',
            'data: {"id":"chatcmpl-stream-1","model":"gpt-4o-2025","choices":[{"index":0,"delta":{"reasoning_content":"workspace..."},"finish_reason":null}]}\n',
            '\ndata: {"id":"chatcmpl-stream-1","model":"gpt-4o-2025","choices":[{"index":0,"delta":{"content":"Let me "},"finish_reason":null}]}\n\n',
            'data: {"id":"chatcmpl-stream-1","model":"gpt-4o-2025","choices":[{"index":0,"delta":{"content":"run two tools."},"finish_reason":null}]}\n\n',
            // Tool call 0 split across two chunks
            'data: {"id":"chatcmpl-stream-1","model":"gpt-4o-2025","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_01","type":"function","function":{"name":"read_file","arguments":"{\\"path\\":"}}]},"finish_reason":null}]}\n\n',
            'data: {"id":"chatcmpl-stream-1","model":"gpt-4o-2025","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"README.md\\"}"}}]},"finish_reason":null}]}\n\n',
            // Tool call 1 with empty arguments (must emit '{}' partial_json so claude.ts parses {})
            'data: {"id":"chatcmpl-stream-1","model":"gpt-4o-2025","choices":[{"index":0,"delta":{"tool_calls":[{"index":1,"id":"call_02","type":"function","function":{"name":"git_status","arguments":""}}]},"finish_reason":"tool_calls"}]}\n\n',
            // Final OpenAI usage-only chunk (`choices: []`)
            'data: {"id":"chatcmpl-stream-1","model":"gpt-4o-2025","choices":[],"usage":{"prompt_tokens":200,"completion_tokens":55,"prompt_tokens_details":{"cached_tokens":80}}}\n\n',
            'data: [DONE]\n\n',
          ]

          return createChunkedSseResponse(sseChunks, {
            'x-request-id': 'req_openai_stream_99',
          })
        }
        return new Response('Not Found', { status: 404 })
      })

      const adapter = new OpenAiCompatibleProviderAdapter('openai')
      const endpoint: ProviderEndpointConfig = {
        provider: 'openai',
        family: 'openai-chat',
        modelId: 'gpt-4o',
        baseUrl: `${origin}/v1`,
        apiKey: 'sk-test-openai-key',
        requiresApiKey: true,
      }
      const req: NormalizedLlmRequest = {
        model: 'gpt-4o',
        systemPrompt: 'System instructions',
        messages: [{ role: 'user', content: 'Check repo' }],
        tools: [
          {
            name: 'read_file',
            description: 'Read a file',
            input_schema: {
              $schema: 'http://json-schema.org/draft-07/schema#',
              cache_control: { type: 'ephemeral' },
              type: 'object',
              properties: { path: { type: 'string' } },
              required: ['path'],
            },
          },
          {
            name: 'git_status',
            input_schema: { defer_loading: true },
          },
        ],
        toolChoice: { type: 'auto' },
        maxOutputTokens: 2048,
        temperature: 0.2,
      }

      const { stream, requestId } = await adapter.streamChat(req, { endpoint })
      expect(requestId).toBe('req_openai_stream_99')
      expect(capturedHeaders?.get('authorization')).toBe(
        'Bearer sk-test-openai-key',
      )
      expect(capturedBody?.stream).toBe(true)
      expect(capturedBody?.stream_options).toEqual({ include_usage: true })

      const events = await collectStreamEvents(stream)

      // Verify exact start -> blocks 0, 1, 2, 3 -> message_delta -> message_stop invariant
      expect(events[0]?.type).toBe('message_start')

      const starts = events.filter(e => e.type === 'content_block_start')
      const stops = events.filter(e => e.type === 'content_block_stop')
      expect(starts.map(s => s.index)).toEqual([0, 1, 2, 3])
      expect(stops.map(s => s.index)).toEqual([0, 1, 2, 3])

      // Reconstruct content per block index
      const thinkingText = events
        .filter(
          e =>
            e.type === 'content_block_delta' &&
            e.index === 0 &&
            e.delta.type === 'thinking_delta',
        )
        .map(e =>
          e.type === 'content_block_delta' && e.delta.type === 'thinking_delta'
            ? e.delta.thinking
            : '',
        )
        .join('')
      expect(thinkingText).toBe('Analyzing workspace...')

      const bodyText = events
        .filter(
          e =>
            e.type === 'content_block_delta' &&
            e.index === 1 &&
            e.delta.type === 'text_delta',
        )
        .map(e =>
          e.type === 'content_block_delta' && e.delta.type === 'text_delta'
            ? e.delta.text
            : '',
        )
        .join('')
      expect(bodyText).toBe('Let me run two tools.')

      const tool0Json = events
        .filter(
          e =>
            e.type === 'content_block_delta' &&
            e.index === 2 &&
            e.delta.type === 'input_json_delta',
        )
        .map(e =>
          e.type === 'content_block_delta' &&
          e.delta.type === 'input_json_delta'
            ? e.delta.partial_json
            : '',
        )
        .join('')
      expect(JSON.parse(tool0Json)).toEqual({ path: 'README.md' })

      const tool1Json = events
        .filter(
          e =>
            e.type === 'content_block_delta' &&
            e.index === 3 &&
            e.delta.type === 'input_json_delta',
        )
        .map(e =>
          e.type === 'content_block_delta' &&
          e.delta.type === 'input_json_delta'
            ? e.delta.partial_json
            : '',
        )
        .join('')
      expect(tool1Json).toBe('{}')
      expect(JSON.parse(tool1Json)).toEqual({})

      const msgDelta = events.find(e => e.type === 'message_delta')
      expect(msgDelta).toBeDefined()
      if (msgDelta?.type === 'message_delta') {
        expect(msgDelta.delta.stop_reason).toBe('tool_use')
        expect(msgDelta.usage.input_tokens).toBe(120) // 200 - 80 cached
        expect(msgDelta.usage.cache_read_input_tokens).toBe(80)
        expect(msgDelta.usage.output_tokens).toBe(55)
      }

      expect(events[events.length - 1]?.type).toBe('message_stop')
    })

    test('supports non-streaming completeChat with o3 reasoning params, structured json_schema, and HTTP 429 APIError', async () => {
      expect(isOpenAiReasoningModel('o1')).toBe(true)
      expect(isOpenAiReasoningModel('o3')).toBe(true)
      expect(isOpenAiReasoningModel('o3-mini')).toBe(true)
      expect(isOpenAiReasoningModel('o4-mini')).toBe(true)
      expect(isOpenAiReasoningModel('gpt-5')).toBe(true)
      expect(isOpenAiReasoningModel('openai/o3-mini')).toBe(true)
      expect(isOpenAiReasoningModel('gpt-4o')).toBe(false)
      expect(isOpenAiReasoningModel('ollama')).toBe(false)

      let capturedO3Body: Record<string, unknown> | undefined
      let returnRateLimit = false

      const { origin } = startTestServer(async req => {
        const url = new URL(req.url)
        if (req.method === 'POST' && url.pathname === '/v1/chat/completions') {
          if (returnRateLimit) {
            return new Response(
              JSON.stringify({
                error: {
                  message: 'Rate limit reached for o3',
                  type: 'tokens',
                  code: 'rate_limit_exceeded',
                },
              }),
              {
                status: 429,
                headers: {
                  'Content-Type': 'application/json',
                  'Retry-After': '4',
                },
              },
            )
          }

          capturedO3Body = (await req.json()) as Record<string, unknown>
          return Response.json(
            {
              id: 'chatcmpl-o3-complete',
              model: 'o3-2025-04-16',
              choices: [
                {
                  index: 0,
                  message: {
                    role: 'assistant',
                    reasoning_content: 'Verified invariants.',
                    content: '{"ok":true,"score":99}',
                  },
                  finish_reason: 'stop',
                },
              ],
              usage: {
                prompt_tokens: 90,
                completion_tokens: 40,
                prompt_tokens_details: { cached_tokens: 30 },
              },
            },
            {
              headers: { 'x-request-id': 'req_o3_1' },
            },
          )
        }
        return new Response('Not Found', { status: 404 })
      })

      const adapter = getNonAnthropicProviderAdapter('openai')
      const endpoint: ProviderEndpointConfig = {
        provider: 'openai',
        family: 'openai-chat',
        modelId: 'o3',
        baseUrl: `${origin}/v1`,
        apiKey: 'sk-o3-key',
        requiresApiKey: true,
      }
      const req: NormalizedLlmRequest = {
        model: 'o3',
        systemPrompt: 'Return strict JSON.',
        messages: [{ role: 'user', content: 'Evaluate score' }],
        tools: [],
        maxOutputTokens: 4096,
        temperature: 0.7, // must be omitted for o3 reasoning models
        effort: 'high',
        outputFormat: {
          type: 'json_schema',
          schema: {
            $schema: 'https://json-schema.org/draft/2020-12/schema',
            type: 'object',
            properties: {
              ok: { type: 'boolean' },
              score: { type: 'number' },
            },
            required: ['ok', 'score'],
            additionalProperties: false,
          },
        },
      }

      const completed = await adapter.completeChat(req, { endpoint })
      expect(completed.requestId).toBe('req_o3_1')
      expect(capturedO3Body?.max_completion_tokens).toBe(4096)
      expect(capturedO3Body?.max_tokens).toBeUndefined()
      expect(capturedO3Body?.temperature).toBeUndefined()
      expect(capturedO3Body?.reasoning_effort).toBe('high')
      expect(capturedO3Body?.response_format).toEqual({
        type: 'json_schema',
        json_schema: {
          name: 'structured_output',
          strict: true,
          schema: sanitizeJsonSchemaForOpenAi(req.outputFormat!.schema),
        },
      })

      expect(completed.data.stop_reason).toBe('end_turn')
      expect(completed.data.content).toEqual([
        {
          type: 'thinking',
          thinking: 'Verified invariants.',
          signature: '',
        },
        {
          type: 'text',
          text: '{"ok":true,"score":99}',
          citations: null,
        },
      ])
      expect(completed.data.usage.input_tokens).toBe(60)
      expect(completed.data.usage.cache_read_input_tokens).toBe(30)
      expect(completed.data.usage.output_tokens).toBe(40)

      // Flip server to 429 and verify Anthropic APIError compatibility for withRetry
      returnRateLimit = true
      let caught429: unknown
      try {
        await adapter.completeChat(req, { endpoint })
      } catch (err) {
        caught429 = err
      }

      expect(caught429).toBeInstanceOf(APIError)
      const apiErr = caught429 as APIError
      expect(apiErr.status).toBe(429)
      expect(apiErr.headers?.get('retry-after')).toBe('4')
      expect(apiErr.message).toContain('[openai]')
      expect(apiErr.message).toContain('Rate limit reached for o3')
    })
  })

  describe('Google Gemini generateContent & streamGenerateContent Adapter', () => {
    test('sanitizes complex Zod JSON schemas and resolves multi-turn functionResponse names + alternating turns', () => {
      const sanitized = sanitizeJsonSchemaForGemini({
        $schema: 'http://json-schema.org/draft-07/schema#',
        type: 'object',
        additionalProperties: false,
        $defs: {
          FilterSpec: {
            type: 'object',
            additionalProperties: false,
            properties: {
              tag: { type: ['string', 'null'], default: null },
            },
            required: [],
          },
        },
        properties: {
          query: { type: 'string', const: 'fixed' },
          limit: { type: ['integer', 'null'], default: null },
          filter: { $ref: '#/$defs/FilterSpec' },
        },
        propertyNames: { type: 'string' },
        required: ['query', 'non_existent_prop'],
      })

      expect(sanitized).toEqual({
        type: 'object',
        properties: {
          query: { type: 'string' },
          limit: { type: 'integer', nullable: true },
          filter: {
            type: 'object',
            properties: {
              tag: { type: 'string', nullable: true },
            },
          },
        },
        required: ['query'],
      })

      const payload = toGeminiRequestPayload({
        model: 'gemini-2.5-pro',
        systemPrompt: 'Follow Gemini tool protocol.',
        messages: [
          { role: 'user', content: 'First user turn' },
          { role: 'user', content: 'Merged second user turn' },
          {
            role: 'assistant',
            content: [
              {
                type: 'thinking',
                thinking: 'Checking directory...',
                signature: 'thought_sig_abc',
              },
              {
                type: 'tool_use',
                id: 'tu_gemini_99',
                name: 'list_files',
                input: { dir: 'src' },
              },
            ],
          },
          {
            role: 'user',
            content: [
              {
                type: 'tool_result',
                tool_use_id: 'tu_gemini_99',
                content: 'index.ts\nproviders/',
              },
            ],
          },
        ],
        tools: [
          {
            name: 'list_files',
            description: 'Lists files in directory',
            input_schema: {
              $schema: 'http://json-schema.org/draft-07/schema#',
              type: 'object',
              additionalProperties: false,
              properties: { dir: { type: ['string', 'null'] } },
              required: [],
            },
          },
        ],
        toolChoice: { type: 'tool', name: 'list_files' },
        maxOutputTokens: 8192,
        thinkingConfig: { type: 'enabled', budgetTokens: 2048 },
      })

      expect(payload.systemInstruction).toEqual({
        parts: [{ text: 'Follow Gemini tool protocol.' }],
      })
      expect(payload.toolConfig).toEqual({
        functionCallingConfig: {
          mode: 'ANY',
          allowedFunctionNames: ['list_files'],
        },
      })
      expect(payload.generationConfig).toEqual({
        maxOutputTokens: 8192,
        thinkingConfig: {
          includeThoughts: true,
          thinkingBudget: 2048,
        },
      })

      const contents = payload.contents as Array<{
        role: string
        parts: Array<Record<string, unknown>>
      }>
      // Adjacent user turns merged -> strictly alternating ['user', 'model', 'user']
      expect(contents.map(c => c.role)).toEqual(['user', 'model', 'user'])
      expect(contents[0]?.parts).toEqual([
        { text: 'First user turn' },
        { text: 'Merged second user turn' },
      ])
      expect(contents[1]?.parts).toEqual([
        {
          text: 'Checking directory...',
          thought: true,
          thoughtSignature: 'thought_sig_abc',
        },
        {
          functionCall: {
            name: 'list_files',
            args: { dir: 'src' },
            id: 'tu_gemini_99',
          },
        },
      ])
      expect(contents[2]?.parts).toEqual([
        {
          functionResponse: {
            name: 'list_files',
            id: 'tu_gemini_99',
            response: { result: 'index.ts\nproviders/' },
          },
        },
      ])
    })

    test('streams thought + text + functionCall over SSE and supports generateContent, listModels, and verifyCredentials', async () => {
      let lastApiKeyHeader: string | null = null
      let lastPathname = ''
      let lastSearch = ''

      const { origin } = startTestServer(async req => {
        const url = new URL(req.url)
        lastApiKeyHeader = req.headers.get('x-goog-api-key')
        lastPathname = url.pathname
        lastSearch = url.search

        if (lastApiKeyHeader !== 'AIza-valid-test-key') {
          return Response.json(
            {
              error: {
                code: 400,
                message: 'API key not valid. Please pass a valid API key.',
                status: 'INVALID_ARGUMENT',
              },
            },
            { status: 400 },
          )
        }

        if (
          req.method === 'POST' &&
          url.pathname ===
            '/v1beta/models/gemini-2.5-pro:streamGenerateContent' &&
          url.searchParams.get('alt') === 'sse'
        ) {
          const chunks = [
            'data: {"responseId":"gem_resp_1","modelVersion":"gemini-2.5-pro","candidates":[{"content":{"role":"model","parts":[{"text":"Planning step...","thought":true,"thoughtSignature":"sig_xyz"}]},"index":0}]}\r\n\r\n',
            'data: {"responseId":"gem_resp_1","modelVersion":"gemini-2.5-pro","candidates":[{"content":{"role":"model","parts":[{"text":"Calling search_code now."}]},"index":0}]}\r\n\r\n',
            'data: {"responseId":"gem_resp_1","modelVersion":"gemini-2.5-pro","candidates":[{"content":{"role":"model","parts":[{"functionCall":{"id":"gem_fc_1","name":"search_code","args":{"pattern":"BetaMessage"}}}]},"finishReason":"STOP","index":0}],"usageMetadata":{"promptTokenCount":140,"candidatesTokenCount":35,"thoughtsTokenCount":25,"cachedContentTokenCount":40}}\r\n\r\n',
          ]
          return createChunkedSseResponse(chunks, {
            'x-goog-request-id': 'goog_req_77',
          })
        }

        if (
          req.method === 'POST' &&
          url.pathname === '/v1beta/models/gemini-2.5-flash:generateContent'
        ) {
          return Response.json({
            responseId: 'gem_nonstream_2',
            modelVersion: 'gemini-2.5-flash',
            candidates: [
              {
                content: {
                  role: 'model',
                  parts: [{ text: 'Fast Gemini response!' }],
                },
                finishReason: 'STOP',
              },
            ],
            usageMetadata: {
              promptTokenCount: 50,
              candidatesTokenCount: 12,
            },
          })
        }

        if (req.method === 'GET' && url.pathname === '/v1beta/models') {
          return Response.json({
            models: [
              {
                name: 'models/gemini-2.5-pro',
                displayName: 'Gemini 2.5 Pro',
                inputTokenLimit: 1_048_576,
                outputTokenLimit: 65_536,
              },
              {
                name: 'models/gemini-2.5-flash',
                displayName: 'Gemini 2.5 Flash',
                inputTokenLimit: 1_048_576,
                outputTokenLimit: 65_536,
              },
            ],
          })
        }

        return new Response('Not Found', { status: 404 })
      })

      const adapter = new GeminiProviderAdapter()
      const endpoint: ProviderEndpointConfig = {
        provider: 'gemini',
        family: 'gemini-generate-content',
        modelId: 'models/gemini-2.5-pro',
        baseUrl: `${origin}/v1beta`,
        apiKey: 'AIza-valid-test-key',
        requiresApiKey: true,
      }

      const streamRes = await adapter.streamChat(
        {
          model: 'models/gemini-2.5-pro',
          systemPrompt: 'Be helpful',
          messages: [{ role: 'user', content: 'Find BetaMessage' }],
          tools: [
            {
              name: 'search_code',
              input_schema: {
                type: 'object',
                properties: { pattern: { type: 'string' } },
              },
            },
          ],
          maxOutputTokens: 4096,
          thinkingConfig: { type: 'adaptive' },
        },
        { endpoint },
      )

      expect(lastPathname).toBe(
        '/v1beta/models/gemini-2.5-pro:streamGenerateContent',
      )
      expect(lastSearch).toBe('?alt=sse')
      expect(streamRes.requestId).toBe('goog_req_77')

      const events = await collectStreamEvents(streamRes.stream)
      expect(events[0]?.type).toBe('message_start')

      const starts = events.filter(e => e.type === 'content_block_start')
      const stops = events.filter(e => e.type === 'content_block_stop')
      expect(starts.map(s => s.index)).toEqual([0, 1, 2])
      expect(stops.map(s => s.index)).toEqual([0, 1, 2])

      const sigDelta = events.find(
        e =>
          e.type === 'content_block_delta' &&
          e.index === 0 &&
          e.delta.type === 'signature_delta',
      )
      expect(sigDelta).toBeDefined()

      const toolDelta = events.find(
        e =>
          e.type === 'content_block_delta' &&
          e.index === 2 &&
          e.delta.type === 'input_json_delta',
      )
      expect(
        toolDelta?.type === 'content_block_delta' &&
          toolDelta.delta.type === 'input_json_delta'
          ? JSON.parse(toolDelta.delta.partial_json)
          : null,
      ).toEqual({ pattern: 'BetaMessage' })

      const msgDelta = events.find(e => e.type === 'message_delta')
      if (msgDelta?.type === 'message_delta') {
        // Must override STOP -> tool_use when a functionCall was emitted!
        expect(msgDelta.delta.stop_reason).toBe('tool_use')
        expect(msgDelta.usage.input_tokens).toBe(100) // 140 - 40 cached
        expect(msgDelta.usage.cache_read_input_tokens).toBe(40)
        expect(msgDelta.usage.output_tokens).toBe(60) // 35 candidates + 25 thoughts
      }

      // Non-streaming generateContent
      const nonStream = await adapter.completeChat(
        {
          model: 'gemini-2.5-flash',
          systemPrompt: '',
          messages: [{ role: 'user', content: 'Ping' }],
          tools: [],
          maxOutputTokens: 512,
        },
        { endpoint },
      )
      expect(nonStream.data.content).toEqual([
        { type: 'text', text: 'Fast Gemini response!', citations: null },
      ])
      expect(nonStream.data.stop_reason).toBe('end_turn')
      expect(nonStream.data.usage.input_tokens).toBe(50)
      expect(nonStream.data.usage.output_tokens).toBe(12)

      // listModels & verifyCredentials
      const discovered = await adapter.listModels({ endpoint })
      expect(discovered).toEqual([
        {
          id: 'gemini-2.5-pro',
          provider: 'gemini',
          displayName: 'Gemini 2.5 Pro',
          contextWindow: 1_048_576,
          maxOutputTokens: 65_536,
        },
        {
          id: 'gemini-2.5-flash',
          provider: 'gemini',
          displayName: 'Gemini 2.5 Flash',
          contextWindow: 1_048_576,
          maxOutputTokens: 65_536,
        },
      ])

      expect(await adapter.verifyCredentials({ endpoint })).toBe(true)
      expect(
        await adapter.verifyCredentials({
          endpoint: { ...endpoint, apiKey: 'bad-key' },
        }),
      ).toBe(false)
    })
  })

  describe('Local Providers (Ollama, LM Studio, vLLM, Local) & Registry', () => {
    test('supports keyless Ollama & LM Studio streaming, /api/tags discovery with /v1/models fallback, and probeLocalProviderHealth', async () => {
      let enableOllamaTags = true
      let sawAuthHeaderOnLocal: string | null = null

      const { origin } = startTestServer(async req => {
        const url = new URL(req.url)
        sawAuthHeaderOnLocal = req.headers.get('authorization')

        if (req.method === 'GET' && url.pathname === '/api/tags') {
          if (!enableOllamaTags) {
            return new Response('Not Found', { status: 404 })
          }
          return Response.json({
            models: [
              {
                name: 'qwen2.5-coder:14b',
                modified_at: '2026-02-15T10:00:00Z',
                size: 9_123_456_789,
                details: {
                  family: 'qwen2',
                  parameter_size: '14.8B',
                },
              },
              {
                name: 'deepseek-r1:8b',
                modified_at: '2026-02-16T12:30:00Z',
                size: 4_900_000_000,
                details: {
                  family: 'llama',
                },
              },
            ],
          })
        }

        if (req.method === 'GET' && url.pathname === '/v1/models') {
          return Response.json({
            object: 'list',
            data: [
              {
                id: 'lmstudio-community/qwen2.5-coder-7b-instruct',
                object: 'model',
              },
            ],
          })
        }

        if (req.method === 'POST' && url.pathname === '/v1/chat/completions') {
          return createChunkedSseResponse([
            'data: {"id":"local-cmpl-1","model":"qwen2.5-coder:14b","choices":[{"index":0,"delta":{"role":"assistant","content":"Local hello "},"finish_reason":null}]}\n\n',
            'data: {"id":"local-cmpl-1","model":"qwen2.5-coder:14b","choices":[{"index":0,"delta":{"content":"from Ollama!"},"finish_reason":"stop"}],"usage":{"prompt_tokens":18,"completion_tokens":6}}\n\n',
            'data: [DONE]\n\n',
          ])
        }

        return new Response('Not Found', { status: 404 })
      })

      const ollamaAdapter = new LocalProviderAdapter('ollama')
      const ollamaEndpoint: ProviderEndpointConfig = {
        provider: 'ollama',
        family: 'openai-chat',
        modelId: 'qwen2.5-coder:14b',
        baseUrl: `${origin}/v1`,
        requiresApiKey: false,
      }

      // 1. Keyless streaming (no Authorization header sent)
      const { stream } = await ollamaAdapter.streamChat(
        {
          model: 'qwen2.5-coder:14b',
          systemPrompt: '',
          messages: [{ role: 'user', content: 'Hi local' }],
          tools: [],
          maxOutputTokens: 256,
        },
        { endpoint: ollamaEndpoint },
      )
      const events = await collectStreamEvents(stream)
      expect(sawAuthHeaderOnLocal).toBeNull()

      const streamedText = events
        .filter(
          e => e.type === 'content_block_delta' && e.delta.type === 'text_delta',
        )
        .map(e =>
          e.type === 'content_block_delta' && e.delta.type === 'text_delta'
            ? e.delta.text
            : '',
        )
        .join('')
      expect(streamedText).toBe('Local hello from Ollama!')

      // 2. Ollama native `/api/tags` discovery
      const tagsModels = await ollamaAdapter.listModels({
        endpoint: ollamaEndpoint,
      })
      expect(tagsModels).toEqual([
        {
          id: 'qwen2.5-coder:14b',
          provider: 'ollama',
          displayName: 'qwen2.5-coder:14b',
          family: 'qwen2',
          sizeBytes: 9_123_456_789,
          modifiedAt: '2026-02-15T10:00:00Z',
        },
        {
          id: 'deepseek-r1:8b',
          provider: 'ollama',
          displayName: 'deepseek-r1:8b',
          family: 'llama',
          sizeBytes: 4_900_000_000,
          modifiedAt: '2026-02-16T12:30:00Z',
        },
      ])

      // 3. Fallback to `/v1/models` when `/api/tags` is unavailable
      enableOllamaTags = false
      const fallbackModels = await ollamaAdapter.listModels({
        endpoint: ollamaEndpoint,
      })
      expect(fallbackModels).toEqual([
        {
          id: 'lmstudio-community/qwen2.5-coder-7b-instruct',
          provider: 'ollama',
        },
      ])

      // 4. LM Studio keyless discovery & credentials verification
      const lmStudioAdapter = getNonAnthropicProviderAdapter('lmstudio')
      const lmEndpoint: ProviderEndpointConfig = {
        provider: 'lmstudio',
        family: 'openai-chat',
        modelId: 'lmstudio-community/qwen2.5-coder-7b-instruct',
        baseUrl: `${origin}/v1`,
        requiresApiKey: false,
      }
      expect(await lmStudioAdapter.verifyCredentials({ endpoint: lmEndpoint })).toBe(
        true,
      )

      // 5. Health probing (live server vs unreachable port)
      const healthy = await probeLocalProviderHealth(`${origin}/v1`)
      expect(healthy.reachable).toBe(true)
      expect(healthy.latencyMs).toBeGreaterThanOrEqual(0)

      const dead = await probeLocalProviderHealth('http://127.0.0.1:1/v1', {
        timeoutMs: 300,
      })
      expect(dead.reachable).toBe(false)
      expect(typeof dead.error).toBe('string')
    })

    test('exposes complete provider descriptors and singleton adapters in registry (including native AnthropicProviderAdapter)', async () => {
      const allProviders = Object.keys(PROVIDER_DESCRIPTORS)
      expect(allProviders).toEqual([
        'anthropic',
        'openai',
        'openrouter',
        'gemini',
        'ollama',
        'lmstudio',
        'vllm',
        'local',
      ])

      expect(isVendorProviderId('gemini')).toBe(true)
      expect(isVendorProviderId('anthropic')).toBe(true)
      expect(isVendorProviderId('firstParty')).toBe(false)
      expect(isVendorProviderId('bedrock')).toBe(false)
      expect(isVendorProviderId('unknown_vendor')).toBe(false)

      expect(isNonAnthropicProvider('anthropic')).toBe(false)
      expect(isNonAnthropicProvider('openai')).toBe(true)
      expect(isNonAnthropicProvider('openrouter')).toBe(true)
      expect(isNonAnthropicProvider('gemini')).toBe(true)
      expect(isNonAnthropicProvider('ollama')).toBe(true)
      expect(isNonAnthropicProvider('lmstudio')).toBe(true)
      expect(isNonAnthropicProvider('vllm')).toBe(true)
      expect(isNonAnthropicProvider('local')).toBe(true)

      expect(getProviderDescriptor('ollama').requiresApiKey).toBe(false)
      expect(getProviderDescriptor('ollama').isLocal).toBe(true)
      expect(getProviderDescriptor('openai').requiresApiKey).toBe(true)
      expect(getProviderDescriptor('anthropic').family).toBe('anthropic-messages')
      expect(getProviderDescriptor('gemini').family).toBe(
        'gemini-generate-content',
      )

      for (const id of [
        'openai',
        'openrouter',
        'gemini',
        'ollama',
        'lmstudio',
        'vllm',
        'local',
      ] as const) {
        const adapter = getNonAnthropicProviderAdapter(id)
        expect(adapter.id).toBe(id)
      }
    })

    test('native AnthropicProviderAdapter streams SSE, completes non-streaming Messages API, counts tokens, and omits proprietary Claude Code headers', async () => {
      const { AnthropicProviderAdapter } = await import(
        '../../src/services/providers/anthropic_adapter.js'
      )
      const adapter = new AnthropicProviderAdapter()
      const seenRequests: Array<{ path: string; headers: Record<string, string>; body: unknown }> = []

      const mockSrv = Bun.serve({
        port: 0,
        async fetch(req) {
          const url = new URL(req.url)
          const hdrs: Record<string, string> = {}
          req.headers.forEach((v, k) => {
            hdrs[k.toLowerCase()] = v
          })
          const body = req.method === 'POST' ? await req.json() : null
          seenRequests.push({ path: url.pathname, headers: hdrs, body })

          if (url.pathname === '/v1/messages/count_tokens') {
            return Response.json({ input_tokens: 123 })
          }
          if (url.pathname === '/v1/models') {
            return Response.json({
              data: [{ id: 'claude-sonnet-4-6', display_name: 'Claude Sonnet 4.6' }],
            })
          }
          if (url.pathname === '/v1/messages') {
            const payload = body as { stream?: boolean; model: string }
            if (payload.stream) {
              const sse = [
                `event: message_start\ndata: ${JSON.stringify({
                  type: 'message_start',
                  message: {
                    id: 'msg_native_1',
                    type: 'message',
                    role: 'assistant',
                    model: payload.model,
                    content: [],
                    stop_reason: null,
                    stop_sequence: null,
                    usage: { input_tokens: 20, output_tokens: 0 },
                  },
                })}\n\n`,
                `event: ping\ndata: {"type":"ping"}\n\n`,
                `event: content_block_start\ndata: ${JSON.stringify({
                  type: 'content_block_start',
                  index: 0,
                  content_block: { type: 'text', text: '' },
                })}\n\n`,
                `event: content_block_delta\ndata: ${JSON.stringify({
                  type: 'content_block_delta',
                  index: 0,
                  delta: { type: 'text_delta', text: 'Native Anthropic SSE!' },
                })}\n\n`,
                `event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n`,
                `event: message_delta\ndata: ${JSON.stringify({
                  type: 'message_delta',
                  delta: { stop_reason: 'end_turn', stop_sequence: null },
                  usage: { output_tokens: 5 },
                })}\n\n`,
                `event: message_stop\ndata: {"type":"message_stop"}\n\n`,
              ].join('')
              return new Response(sse, {
                status: 200,
                headers: {
                  'Content-Type': 'text/event-stream',
                  'request-id': 'req_ant_native_sse',
                },
              })
            }

            return Response.json(
              {
                id: 'msg_native_sync',
                type: 'message',
                role: 'assistant',
                model: payload.model,
                content: [{ type: 'text', text: 'Native Anthropic JSON!' }],
                stop_reason: 'end_turn',
                stop_sequence: null,
                usage: { input_tokens: 15, output_tokens: 4 },
              },
              { headers: { 'request-id': 'req_ant_native_sync' } },
            )
          }
          return new Response('Not found', { status: 404 })
        },
      })
      activeServers.push(mockSrv)

      const endpoint = {
        provider: 'anthropic' as const,
        family: 'anthropic-messages' as const,
        modelId: 'claude-sonnet-4-6',
        baseUrl: `http://127.0.0.1:${mockSrv.port}/v1`,
        apiKey: 'sk-ant-native-key',
        requiresApiKey: true,
      }

      const streamRes = await adapter.streamChat(
        {
          model: 'claude-sonnet-4-6',
          systemPrompt: 'You are Copilot CLI.',
          messages: [{ role: 'user', content: 'hi' }],
          tools: [],
          maxOutputTokens: 256,
        },
        { endpoint },
      )
      expect(streamRes.requestId).toBe('req_ant_native_sse')
      const events: BetaRawMessageStreamEvent[] = []
      for await (const ev of streamRes.stream) {
        events.push(ev)
      }
      expect(events.map(e => e.type)).toEqual([
        'message_start',
        'content_block_start',
        'content_block_delta',
        'content_block_stop',
        'message_delta',
        'message_stop',
      ])

      const syncRes = await adapter.completeChat(
        {
          model: 'claude-sonnet-4-6',
          systemPrompt: 'You are Copilot CLI.',
          messages: [{ role: 'user', content: 'sync' }],
          tools: [],
          maxOutputTokens: 128,
        },
        { endpoint },
      )
      expect(syncRes.requestId).toBe('req_ant_native_sync')
      expect(syncRes.data.content[0]).toEqual({
        type: 'text',
        text: 'Native Anthropic JSON!',
      })

      const tokenRes = await adapter.countTokensRaw(
        {
          model: 'claude-sonnet-4-6',
          messages: [{ role: 'user', content: 'count me' }],
        },
        { endpoint },
      )
      expect(tokenRes.input_tokens).toBe(123)

      const models = await adapter.listModels({ endpoint })
      expect(models[0]?.id).toBe('claude-sonnet-4-6')
      expect(await adapter.verifyCredentials({ endpoint })).toBe(true)

      // Verify clean headers: x-api-key + anthropic-version + vendor-neutral copilot-cli UA, NO Claude Code headers
      const firstHeaders = seenRequests[0]!.headers
      expect(firstHeaders['x-api-key']).toBe('sk-ant-native-key')
      expect(firstHeaders['anthropic-version']).toBe('2023-06-01')
      expect(firstHeaders['user-agent']).toContain('copilot-cli/')
      expect(firstHeaders['user-agent']).not.toContain('claude-cli/')
      expect(firstHeaders['x-claude-code-session-id']).toBeUndefined()
    })
  })
})
