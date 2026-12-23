/**
 * Bidirectional protocol translators between Anthropic Messages (`MessageParam`,
 * `BetaToolChoice`, `BetaMessage`, `BetaContentBlock`, `BetaUsage`) and:
 * 1. OpenAI Chat Completions (`/v1/chat/completions`, reasoning models, tool_calls)
 * 2. Google Gemini `generateContent` (`/v1beta/models/*:generateContent`)
 */

import type {
  BetaContentBlock,
  BetaMessage,
  BetaStopReason,
  BetaToolChoice,
  BetaUsage,
} from '@anthropic-ai/sdk/resources/beta/messages/messages.mjs'
import type { MessageParam } from '@anthropic-ai/sdk/resources/messages.mjs'
import { randomUUID } from '../../utilities/crypto.js'
import type { NormalizedLlmRequest, NormalizedToolSchema } from './types.js'

// =============================================================================
// Shared Content & Usage Helpers
// =============================================================================

export function serializeToolResultContent(content: unknown): string {
  if (content === undefined || content === null) {
    return ''
  }
  if (typeof content === 'string') {
    return content
  }
  if (Array.isArray(content)) {
    const parts: string[] = []
    for (const item of content) {
      if (typeof item === 'string') {
        parts.push(item)
      } else if (item && typeof item === 'object') {
        const block = item as Record<string, unknown>
        if (block.type === 'text' && typeof block.text === 'string') {
          parts.push(block.text)
        } else if (block.type === 'image') {
          parts.push('[Image content]')
        } else {
          parts.push(JSON.stringify(block))
        }
      }
    }
    return parts.join('\n')
  }
  if (typeof content === 'object') {
    return JSON.stringify(content)
  }
  return String(content)
}

export function buildNormalizedBetaUsage(params: {
  inputTokens: number
  outputTokens: number
  cacheReadInputTokens?: number
  cacheCreationInputTokens?: number
}): BetaUsage {
  return {
    input_tokens: Math.max(0, params.inputTokens),
    output_tokens: Math.max(0, params.outputTokens),
    cache_creation_input_tokens: Math.max(
      0,
      params.cacheCreationInputTokens ?? 0,
    ),
    cache_read_input_tokens: Math.max(0, params.cacheReadInputTokens ?? 0),
    cache_creation: null,
    server_tool_use: null,
    service_tier: 'standard',
  }
}

function safeJsonParseObject(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!trimmed) {
      return {}
    }
    try {
      const parsed: unknown = JSON.parse(trimmed)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>
      }
    } catch {
      return {}
    }
  }
  return {}
}

// =============================================================================
// OpenAI Chat Completions Translation
// =============================================================================

export type OpenAiContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } }

export interface OpenAiToolCall {
  id: string
  type: 'function'
  function: {
    name: string
    arguments: string
  }
}

export type OpenAiChatMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string | OpenAiContentPart[] }
  | {
      role: 'assistant'
      content: string | null
      tool_calls?: OpenAiToolCall[]
    }
  | {
      role: 'tool'
      tool_call_id: string
      content: string
    }

export interface OpenAiToolDefinition {
  type: 'function'
  function: {
    name: string
    description?: string
    parameters: Record<string, unknown>
  }
}

export type OpenAiToolChoice =
  | 'auto'
  | 'none'
  | 'required'
  | { type: 'function'; function: { name: string } }

const OPENAI_STRIPPED_SCHEMA_KEYS = new Set<string>([
  '$schema',
  'cache_control',
  'defer_loading',
])

function sanitizeOpenAiSchemaNode(node: unknown): unknown {
  if (Array.isArray(node)) {
    return node.map(item => sanitizeOpenAiSchemaNode(item))
  }
  if (!node || typeof node !== 'object') {
    return node
  }
  const record = node as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(record)) {
    if (OPENAI_STRIPPED_SCHEMA_KEYS.has(key)) {
      continue
    }
    out[key] = sanitizeOpenAiSchemaNode(value)
  }
  return out
}

/**
 * Sanitizes a tool or structured-output JSON Schema for OpenAI Chat Completions:
 * strips `$schema`, `cache_control`, and `defer_loading`, and guarantees a root
 * `{ type: 'object', properties: ... }` structure.
 */
export function sanitizeJsonSchemaForOpenAi(
  schema: Record<string, unknown>,
): Record<string, unknown> {
  const cleaned = sanitizeOpenAiSchemaNode(schema)
  const root =
    cleaned && typeof cleaned === 'object' && !Array.isArray(cleaned)
      ? (cleaned as Record<string, unknown>)
      : {}

  const properties =
    root.properties &&
    typeof root.properties === 'object' &&
    !Array.isArray(root.properties)
      ? (root.properties as Record<string, unknown>)
      : {}

  return {
    ...root,
    type: 'object',
    properties,
  }
}

function extractDocumentBlockAsOpenAiParts(
  docBlock: Record<string, unknown>,
): OpenAiContentPart[] {
  const source = docBlock.source as Record<string, unknown> | undefined
  const title =
    typeof docBlock.title === 'string' && docBlock.title
      ? docBlock.title
      : undefined

  if (!source || typeof source !== 'object') {
    return []
  }

  if (source.type === 'text' && typeof source.data === 'string') {
    const prefix = title ? `[Document: ${title}]\n` : ''
    return [{ type: 'text', text: `${prefix}${source.data}` }]
  }

  if (source.type === 'content') {
    if (typeof source.content === 'string') {
      return [{ type: 'text', text: source.content }]
    }
    if (Array.isArray(source.content)) {
      const parts: OpenAiContentPart[] = []
      for (const sub of source.content) {
        if (!sub || typeof sub !== 'object') continue
        const subRec = sub as Record<string, unknown>
        if (subRec.type === 'text' && typeof subRec.text === 'string') {
          parts.push({ type: 'text', text: subRec.text })
        } else if (subRec.type === 'image') {
          const imgPart = imageBlockToOpenAiPart(subRec)
          if (imgPart) parts.push(imgPart)
        }
      }
      return parts
    }
  }

  if (source.type === 'url' && typeof source.url === 'string') {
    return [
      {
        type: 'text',
        text: `[Document${title ? `: ${title}` : ''} (${source.url})]`,
      },
    ]
  }

  if (source.type === 'base64' && typeof source.data === 'string') {
    const mediaType =
      typeof source.media_type === 'string'
        ? source.media_type
        : 'application/pdf'
    return [
      {
        type: 'text',
        text: `[Attached document${title ? `: ${title}` : ''} (${mediaType})]`,
      },
    ]
  }

  return []
}

function imageBlockToOpenAiPart(
  imgBlock: Record<string, unknown>,
): OpenAiContentPart | null {
  const source = imgBlock.source as Record<string, unknown> | undefined
  if (!source || typeof source !== 'object') {
    return null
  }
  if (
    source.type === 'base64' &&
    typeof source.media_type === 'string' &&
    typeof source.data === 'string'
  ) {
    return {
      type: 'image_url',
      image_url: {
        url: `data:${source.media_type};base64,${source.data}`,
      },
    }
  }
  if (source.type === 'url' && typeof source.url === 'string') {
    return {
      type: 'image_url',
      image_url: {
        url: source.url,
      },
    }
  }
  return null
}

/**
 * Translates Anthropic `systemPrompt` + `MessageParam[]` into OpenAI Chat
 * Completions messages:
 * - Emits `{ role: 'system', content }` when `systemPrompt` is non-empty.
 * - Extracts `tool_result` blocks from `user` messages first as individual
 *   `{ role: 'tool', tool_call_id, content }` messages before remaining user content.
 * - Combines assistant `text` blocks and `tool_use` blocks into `{ role: 'assistant', content, tool_calls }`,
 *   omitting internal `thinking`/`redacted_thinking` fields rejected by OpenAI.
 */
export function toOpenAiMessages(
  systemPrompt: string,
  messages: readonly MessageParam[],
): OpenAiChatMessage[] {
  const result: OpenAiChatMessage[] = []

  if (systemPrompt.trim().length > 0) {
    result.push({
      role: 'system',
      content: systemPrompt,
    })
  }

  for (const msg of messages) {
    if (msg.role === 'user') {
      if (typeof msg.content === 'string') {
        result.push({
          role: 'user',
          content: msg.content,
        })
        continue
      }

      if (!Array.isArray(msg.content)) {
        continue
      }

      const remainingParts: OpenAiContentPart[] = []
      let hasImagePart = false

      for (const rawBlock of msg.content) {
        if (!rawBlock || typeof rawBlock !== 'object') continue
        const block = rawBlock as unknown as Record<string, unknown>

        if (
          block.type === 'tool_result' &&
          typeof block.tool_use_id === 'string'
        ) {
          result.push({
            role: 'tool',
            tool_call_id: block.tool_use_id,
            content: serializeToolResultContent(block.content),
          })
        } else if (block.type === 'text' && typeof block.text === 'string') {
          remainingParts.push({ type: 'text', text: block.text })
        } else if (block.type === 'image') {
          const imgPart = imageBlockToOpenAiPart(block)
          if (imgPart) {
            hasImagePart = true
            remainingParts.push(imgPart)
          }
        } else if (block.type === 'document') {
          const docParts = extractDocumentBlockAsOpenAiParts(block)
          for (const dp of docParts) {
            if (dp.type === 'image_url') {
              hasImagePart = true
            }
            remainingParts.push(dp)
          }
        }
      }

      if (remainingParts.length > 0) {
        if (!hasImagePart) {
          const combinedText = remainingParts
            .filter(
              (p): p is { type: 'text'; text: string } => p.type === 'text',
            )
            .map(p => p.text)
            .join('\n')
          result.push({
            role: 'user',
            content: combinedText,
          })
        } else {
          result.push({
            role: 'user',
            content: remainingParts,
          })
        }
      }
      continue
    }

    if (msg.role === 'assistant') {
      if (typeof msg.content === 'string') {
        result.push({
          role: 'assistant',
          content: msg.content,
        })
        continue
      }

      if (!Array.isArray(msg.content)) {
        continue
      }

      const textChunks: string[] = []
      let sawExplicitTextBlock = false
      const toolCalls: OpenAiToolCall[] = []

      for (const rawBlock of msg.content) {
        if (!rawBlock || typeof rawBlock !== 'object') continue
        const block = rawBlock as unknown as Record<string, unknown>

        if (block.type === 'text' && typeof block.text === 'string') {
          sawExplicitTextBlock = true
          if (block.text.length > 0) {
            textChunks.push(block.text)
          }
        } else if (
          block.type === 'tool_use' &&
          typeof block.id === 'string' &&
          typeof block.name === 'string'
        ) {
          const serializedArgs =
            typeof block.input === 'string'
              ? block.input
              : JSON.stringify(block.input ?? {})
          toolCalls.push({
            id: block.id,
            type: 'function',
            function: {
              name: block.name,
              arguments: serializedArgs,
            },
          })
        }
        // Ignore `thinking`, `redacted_thinking`, `server_tool_use`, etc.
      }

      if (toolCalls.length > 0) {
        result.push({
          role: 'assistant',
          content: textChunks.length > 0 ? textChunks.join('\n') : null,
          tool_calls: toolCalls,
        })
      } else if (textChunks.length > 0 || sawExplicitTextBlock) {
        result.push({
          role: 'assistant',
          content: textChunks.join('\n'),
        })
      }
    }
  }

  return result
}

export function toOpenAiTools(
  tools: readonly NormalizedToolSchema[],
): OpenAiToolDefinition[] {
  return tools.map(tool => ({
    type: 'function',
    function: {
      name: tool.name,
      ...(tool.description ? { description: tool.description } : {}),
      parameters: sanitizeJsonSchemaForOpenAi(tool.input_schema),
    },
  }))
}

export function toOpenAiToolChoice(
  toolChoice?: BetaToolChoice,
): OpenAiToolChoice | undefined {
  if (!toolChoice) {
    return undefined
  }
  switch (toolChoice.type) {
    case 'auto':
      return 'auto'
    case 'none':
      return 'none'
    case 'any':
      return 'required'
    case 'tool':
      return {
        type: 'function',
        function: { name: toolChoice.name },
      }
  }
}

/**
 * Returns true if `modelId` is an OpenAI reasoning series model (`o1`, `o3`,
 * `o4`, or `gpt-5`), including vendor-prefixed IDs such as `openai/o3-mini`.
 */
export function isOpenAiReasoningModel(modelId: string): boolean {
  const bare = modelId.includes('/')
    ? (modelId.split('/').pop() ?? modelId)
    : modelId
  return /^o[134](-|$)/i.test(bare) || /^gpt-5/i.test(bare)
}

export function mapOpenAiFinishReason(
  finishReason: unknown,
  hasToolCalls: boolean,
): BetaStopReason {
  if (finishReason === 'tool_calls' || finishReason === 'function_call') {
    return 'tool_use'
  }
  if (finishReason === 'length') {
    return 'max_tokens'
  }
  if (finishReason === 'content_filter') {
    return 'refusal'
  }
  if (hasToolCalls) {
    return 'tool_use'
  }
  return 'end_turn'
}

export function parseOpenAiUsage(rawUsage: unknown): {
  inputTokens: number
  outputTokens: number
  cacheReadInputTokens: number
} {
  if (!rawUsage || typeof rawUsage !== 'object') {
    return { inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0 }
  }
  const usage = rawUsage as Record<string, unknown>
  const promptTokens =
    typeof usage.prompt_tokens === 'number' ? usage.prompt_tokens : 0
  const completionTokens =
    typeof usage.completion_tokens === 'number' ? usage.completion_tokens : 0
  const promptDetails =
    usage.prompt_tokens_details &&
    typeof usage.prompt_tokens_details === 'object'
      ? (usage.prompt_tokens_details as Record<string, unknown>)
      : undefined
  const cachedTokens =
    typeof promptDetails?.cached_tokens === 'number'
      ? promptDetails.cached_tokens
      : 0

  return {
    inputTokens: Math.max(0, promptTokens - cachedTokens),
    outputTokens: Math.max(0, completionTokens),
    cacheReadInputTokens: Math.max(0, cachedTokens),
  }
}

/**
 * Translates a non-streaming OpenAI Chat Completion JSON payload into an
 * Anthropic `BetaMessage`.
 */
export function openAiCompletionToBetaMessage(
  json: Record<string, unknown>,
  fallbackModel: string,
): BetaMessage {
  const id =
    typeof json.id === 'string' && json.id.length > 0
      ? json.id
      : `msg_${randomUUID()}`
  const model =
    typeof json.model === 'string' && json.model.length > 0
      ? json.model
      : fallbackModel

  const choices = Array.isArray(json.choices) ? json.choices : []
  const firstChoice =
    choices[0] && typeof choices[0] === 'object'
      ? (choices[0] as Record<string, unknown>)
      : undefined
  const message =
    firstChoice?.message && typeof firstChoice.message === 'object'
      ? (firstChoice.message as Record<string, unknown>)
      : undefined

  const content: BetaContentBlock[] = []

  const reasoningText =
    typeof message?.reasoning_content === 'string'
      ? message.reasoning_content
      : typeof message?.reasoning === 'string'
        ? message.reasoning
        : ''
  if (reasoningText.length > 0) {
    content.push({
      type: 'thinking',
      thinking: reasoningText,
      signature: '',
    })
  }

  if (typeof message?.content === 'string' && message.content.length > 0) {
    content.push({
      type: 'text',
      text: message.content,
      citations: null,
    })
  } else if (Array.isArray(message?.content)) {
    const joined = message.content
      .map(part => {
        if (typeof part === 'string') return part
        if (part && typeof part === 'object') {
          const rec = part as Record<string, unknown>
          if (typeof rec.text === 'string') return rec.text
        }
        return ''
      })
      .join('')
    if (joined.length > 0) {
      content.push({
        type: 'text',
        text: joined,
        citations: null,
      })
    }
  } else if (
    typeof message?.refusal === 'string' &&
    message.refusal.length > 0
  ) {
    content.push({
      type: 'text',
      text: message.refusal,
      citations: null,
    })
  }

  let hasToolCalls = false
  if (Array.isArray(message?.tool_calls)) {
    message.tool_calls.forEach((rawTc, idx) => {
      if (!rawTc || typeof rawTc !== 'object') return
      const tc = rawTc as Record<string, unknown>
      const fn =
        tc.function && typeof tc.function === 'object'
          ? (tc.function as Record<string, unknown>)
          : undefined
      const name =
        typeof fn?.name === 'string' && fn.name.length > 0
          ? fn.name
          : 'unknown_tool'
      const callId =
        typeof tc.id === 'string' && tc.id.length > 0
          ? tc.id
          : `call_${idx}_${randomUUID().slice(0, 8)}`
      const input = safeJsonParseObject(fn?.arguments)
      hasToolCalls = true
      content.push({
        type: 'tool_use',
        id: callId,
        name,
        input,
      })
    })
  }

  const parsedUsage = parseOpenAiUsage(json.usage)

  return {
    id,
    type: 'message',
    role: 'assistant',
    model,
    container: null,
    content,
    stop_reason: mapOpenAiFinishReason(
      firstChoice?.finish_reason,
      hasToolCalls,
    ),
    stop_sequence: null,
    usage: buildNormalizedBetaUsage(parsedUsage),
  }
}

// =============================================================================
// Google Gemini `generateContent` Translation
// =============================================================================

const GEMINI_STRIPPED_SCHEMA_KEYS = new Set<string>([
  '$schema',
  'additionalProperties',
  '$defs',
  'definitions',
  'const',
  'propertyNames',
  'cache_control',
  'defer_loading',
  '$ref',
])

function resolveSchemaRef(
  ref: string,
  rootDefs: Record<string, unknown>,
): Record<string, unknown> | null {
  const prefixes = ['#/$defs/', '#/definitions/']
  for (const prefix of prefixes) {
    if (ref.startsWith(prefix)) {
      const defName = ref.slice(prefix.length)
      const target = rootDefs[defName]
      if (target && typeof target === 'object' && !Array.isArray(target)) {
        return target as Record<string, unknown>
      }
    }
  }
  return null
}

function sanitizeGeminiSchemaNode(
  node: unknown,
  rootDefs: Record<string, unknown>,
  seenRefs: Set<string>,
): Record<string, unknown> {
  if (!node || typeof node !== 'object' || Array.isArray(node)) {
    return {}
  }

  let record = node as Record<string, unknown>

  // Inline local `$ref` pointers before `$defs` / `definitions` are stripped
  if (typeof record.$ref === 'string' && !seenRefs.has(record.$ref)) {
    const resolved = resolveSchemaRef(record.$ref, rootDefs)
    if (resolved) {
      const nextSeen = new Set(seenRefs)
      nextSeen.add(record.$ref)
      const merged: Record<string, unknown> = { ...resolved, ...record }
      delete merged.$ref
      return sanitizeGeminiSchemaNode(merged, rootDefs, nextSeen)
    }
  }

  const out: Record<string, unknown> = {}

  for (const [key, value] of Object.entries(record)) {
    if (GEMINI_STRIPPED_SCHEMA_KEYS.has(key)) {
      continue
    }
    if (key === 'default' && value === null) {
      continue
    }

    if (key === 'type') {
      if (Array.isArray(value)) {
        const hasNull = value.includes('null')
        const nonNull = value.filter(
          (t): t is string => typeof t === 'string' && t !== 'null',
        )
        if (nonNull.length === 1) {
          out.type = nonNull[0]
          if (hasNull) {
            out.nullable = true
          }
        } else if (nonNull.length > 1) {
          out.anyOf = nonNull.map(t => ({ type: t }))
          if (hasNull) {
            out.nullable = true
          }
        } else {
          out.type = 'string'
          out.nullable = true
        }
      } else if (typeof value === 'string') {
        out.type = value
      }
      continue
    }

    if (key === 'properties') {
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        const cleanProps: Record<string, unknown> = {}
        for (const [propName, propSchema] of Object.entries(
          value as Record<string, unknown>,
        )) {
          cleanProps[propName] = sanitizeGeminiSchemaNode(
            propSchema,
            rootDefs,
            seenRefs,
          )
        }
        out.properties = cleanProps
      }
      continue
    }

    if (key === 'items') {
      if (Array.isArray(value)) {
        out.items =
          value.length > 0
            ? sanitizeGeminiSchemaNode(value[0], rootDefs, seenRefs)
            : {}
      } else if (value && typeof value === 'object') {
        out.items = sanitizeGeminiSchemaNode(value, rootDefs, seenRefs)
      }
      continue
    }

    if (key === 'anyOf' || key === 'oneOf' || key === 'allOf') {
      if (Array.isArray(value)) {
        const branches = value.filter(
          (b): b is Record<string, unknown> =>
            Boolean(b) && typeof b === 'object' && !Array.isArray(b),
        )
        const nonNullBranches = branches.filter(b => b.type !== 'null')
        const hadNullBranch = nonNullBranches.length !== branches.length

        if (
          (key === 'anyOf' || key === 'oneOf') &&
          hadNullBranch &&
          nonNullBranches.length === 1
        ) {
          const collapsed = sanitizeGeminiSchemaNode(
            nonNullBranches[0],
            rootDefs,
            seenRefs,
          )
          Object.assign(out, collapsed)
          out.nullable = true
        } else if (nonNullBranches.length > 0) {
          out[key] = nonNullBranches.map(b =>
            sanitizeGeminiSchemaNode(b, rootDefs, seenRefs),
          )
          if (hadNullBranch) {
            out.nullable = true
          }
        }
      }
      continue
    }

    if (key === 'required') {
      if (Array.isArray(value)) {
        const reqList = value.filter(
          (r): r is string => typeof r === 'string' && r.length > 0,
        )
        if (reqList.length > 0) {
          out.required = reqList
        }
      }
      continue
    }

    out[key] = value
  }

  // Filter `required` to keys present in `properties` (Gemini rejects dangling required keys)
  if (
    Array.isArray(out.required) &&
    out.properties &&
    typeof out.properties === 'object'
  ) {
    const propKeys = new Set(
      Object.keys(out.properties as Record<string, unknown>),
    )
    const filteredReq = (out.required as string[]).filter(k => propKeys.has(k))
    if (filteredReq.length > 0) {
      out.required = filteredReq
    } else {
      delete out.required
    }
  }

  return out
}

/**
 * Recursively sanitizes a JSON Schema for Google Gemini's strict schema validator:
 * strips `$schema`, `additionalProperties`, `$defs`, `definitions`, `default: null`,
 * `const`, `propertyNames`, empty `required: []`, and converts union
 * `type: ['string', 'null']` into `{ type: 'string', nullable: true }`.
 */
export function sanitizeJsonSchemaForGemini(
  schema: unknown,
): Record<string, unknown> {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
    return { type: 'object', properties: {} }
  }
  const root = schema as Record<string, unknown>
  const rootDefs: Record<string, unknown> = {
    ...(root.definitions &&
    typeof root.definitions === 'object' &&
    !Array.isArray(root.definitions)
      ? (root.definitions as Record<string, unknown>)
      : {}),
    ...(root.$defs &&
    typeof root.$defs === 'object' &&
    !Array.isArray(root.$defs)
      ? (root.$defs as Record<string, unknown>)
      : {}),
  }

  const sanitized = sanitizeGeminiSchemaNode(root, rootDefs, new Set())
  if (!sanitized.type && sanitized.properties) {
    sanitized.type = 'object'
  }
  return sanitized
}

export interface GeminiContentTurn {
  role: 'user' | 'model'
  parts: Array<Record<string, unknown>>
}

/**
 * Builds a complete Google Gemini `generateContent` / `streamGenerateContent`
 * request payload from a `NormalizedLlmRequest`, enforcing alternating
 * `user`/`model` turns and resolving `tool_use_id -> functionName` for
 * `functionResponse` parts.
 */
export function toGeminiRequestPayload(
  req: NormalizedLlmRequest,
): Record<string, unknown> {
  // Pass 1: Index all assistant `tool_use` IDs -> function names
  const toolUseIdToName = new Map<string, string>()
  for (const msg of req.messages) {
    if (!Array.isArray(msg.content)) continue
    for (const rawBlock of msg.content) {
      if (!rawBlock || typeof rawBlock !== 'object') continue
      const block = rawBlock as unknown as Record<string, unknown>
      if (
        block.type === 'tool_use' &&
        typeof block.id === 'string' &&
        typeof block.name === 'string'
      ) {
        toolUseIdToName.set(block.id, block.name)
      }
    }
  }

  // Pass 2: Build alternating `contents` array, merging adjacent same-role turns
  const contents: GeminiContentTurn[] = []

  const pushTurn = (
    role: 'user' | 'model',
    parts: Array<Record<string, unknown>>,
  ): void => {
    if (parts.length === 0) {
      return
    }
    const prev = contents[contents.length - 1]
    if (prev && prev.role === role) {
      prev.parts.push(...parts)
    } else {
      contents.push({ role, parts })
    }
  }

  for (const msg of req.messages) {
    const geminiRole: 'user' | 'model' =
      msg.role === 'assistant' ? 'model' : 'user'

    if (typeof msg.content === 'string') {
      if (msg.content.length > 0) {
        pushTurn(geminiRole, [{ text: msg.content }])
      }
      continue
    }

    if (!Array.isArray(msg.content)) {
      continue
    }

    const parts: Array<Record<string, unknown>> = []

    for (const rawBlock of msg.content) {
      if (!rawBlock || typeof rawBlock !== 'object') continue
      const block = rawBlock as unknown as Record<string, unknown>

      switch (block.type) {
        case 'thinking': {
          if (
            typeof block.thinking === 'string' &&
            (block.thinking.length > 0 || typeof block.signature === 'string')
          ) {
            parts.push({
              text: block.thinking,
              thought: true,
              ...(typeof block.signature === 'string' &&
              block.signature.length > 0
                ? { thoughtSignature: block.signature }
                : {}),
            })
          }
          break
        }

        case 'text': {
          if (typeof block.text === 'string' && block.text.length > 0) {
            parts.push({ text: block.text })
          }
          break
        }

        case 'image': {
          const source = block.source as Record<string, unknown> | undefined
          if (
            source?.type === 'base64' &&
            typeof source.media_type === 'string' &&
            typeof source.data === 'string'
          ) {
            parts.push({
              inlineData: {
                mimeType: source.media_type,
                data: source.data,
              },
            })
          } else if (
            source?.type === 'url' &&
            typeof source.url === 'string'
          ) {
            parts.push({
              fileData: {
                fileUri: source.url,
                mimeType: 'image/jpeg',
              },
            })
          }
          break
        }

        case 'document': {
          const source = block.source as Record<string, unknown> | undefined
          if (
            source?.type === 'base64' &&
            typeof source.media_type === 'string' &&
            typeof source.data === 'string'
          ) {
            parts.push({
              inlineData: {
                mimeType: source.media_type,
                data: source.data,
              },
            })
          } else if (
            source?.type === 'text' &&
            typeof source.data === 'string'
          ) {
            parts.push({ text: source.data })
          } else if (
            source?.type === 'url' &&
            typeof source.url === 'string'
          ) {
            parts.push({
              fileData: {
                fileUri: source.url,
                mimeType: 'application/pdf',
              },
            })
          }
          break
        }

        case 'tool_use': {
          if (typeof block.name === 'string' && typeof block.id === 'string') {
            const args =
              block.input &&
              typeof block.input === 'object' &&
              !Array.isArray(block.input)
                ? (block.input as Record<string, unknown>)
                : safeJsonParseObject(block.input)
            parts.push({
              functionCall: {
                name: block.name,
                args,
                id: block.id,
              },
            })
          }
          break
        }

        case 'tool_result': {
          if (typeof block.tool_use_id === 'string') {
            const resolvedName =
              toolUseIdToName.get(block.tool_use_id) ?? 'tool'
            parts.push({
              functionResponse: {
                name: resolvedName,
                id: block.tool_use_id,
                response: {
                  result: serializeToolResultContent(block.content),
                },
              },
            })
          }
          break
        }

        default:
          break
      }
    }

    pushTurn(geminiRole, parts)
  }

  const payload: Record<string, unknown> = {
    contents,
  }

  if (req.systemPrompt.trim().length > 0) {
    payload.systemInstruction = {
      parts: [{ text: req.systemPrompt }],
    }
  }

  if (req.tools.length > 0) {
    payload.tools = [
      {
        functionDeclarations: req.tools.map(tool => ({
          name: tool.name,
          ...(tool.description ? { description: tool.description } : {}),
          parameters: sanitizeJsonSchemaForGemini(tool.input_schema),
        })),
      },
    ]
  }

  if (req.toolChoice) {
    switch (req.toolChoice.type) {
      case 'auto':
        payload.toolConfig = {
          functionCallingConfig: { mode: 'AUTO' },
        }
        break
      case 'any':
        payload.toolConfig = {
          functionCallingConfig: { mode: 'ANY' },
        }
        break
      case 'none':
        payload.toolConfig = {
          functionCallingConfig: { mode: 'NONE' },
        }
        break
      case 'tool':
        payload.toolConfig = {
          functionCallingConfig: {
            mode: 'ANY',
            allowedFunctionNames: [req.toolChoice.name],
          },
        }
        break
    }
  }

  const generationConfig: Record<string, unknown> = {
    maxOutputTokens: req.maxOutputTokens,
  }
  if (req.temperature !== undefined) {
    generationConfig.temperature = req.temperature
  }
  if (req.stopSequences && req.stopSequences.length > 0) {
    generationConfig.stopSequences = req.stopSequences
  }
  if (req.outputFormat?.type === 'json_schema') {
    generationConfig.responseMimeType = 'application/json'
    generationConfig.responseJsonSchema = sanitizeJsonSchemaForGemini(
      req.outputFormat.schema,
    )
  }

  const cleanModel = req.model.replace(/^models\//, '')
  if (
    req.thinkingConfig &&
    req.thinkingConfig.type !== 'disabled' &&
    /^gemini-(2\.5|3)/i.test(cleanModel)
  ) {
    const budget =
      req.thinkingConfig.type === 'enabled' &&
      req.thinkingConfig.budgetTokens > 0
        ? req.thinkingConfig.budgetTokens
        : undefined
    generationConfig.thinkingConfig = {
      includeThoughts: true,
      ...(budget !== undefined ? { thinkingBudget: budget } : {}),
    }
  }

  payload.generationConfig = generationConfig

  if (req.extraBody) {
    Object.assign(payload, req.extraBody)
  }

  return payload
}

export function mapGeminiFinishReason(
  finishReason: unknown,
  sawFunctionCall: boolean,
): BetaStopReason {
  if (sawFunctionCall) {
    return 'tool_use'
  }
  switch (finishReason) {
    case 'MAX_TOKENS':
      return 'max_tokens'
    case 'SAFETY':
    case 'RECITATION':
    case 'PROHIBITED_CONTENT':
    case 'BLOCKLIST':
    case 'SPII':
      return 'refusal'
    case 'STOP':
    default:
      return 'end_turn'
  }
}

export function parseGeminiUsageMetadata(rawUsage: unknown): {
  inputTokens: number
  outputTokens: number
  cacheReadInputTokens: number
} {
  if (!rawUsage || typeof rawUsage !== 'object') {
    return { inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0 }
  }
  const meta = rawUsage as Record<string, unknown>
  const promptTokens =
    typeof meta.promptTokenCount === 'number' ? meta.promptTokenCount : 0
  const candidatesTokens =
    typeof meta.candidatesTokenCount === 'number'
      ? meta.candidatesTokenCount
      : 0
  const thoughtsTokens =
    typeof meta.thoughtsTokenCount === 'number' ? meta.thoughtsTokenCount : 0
  const cachedTokens =
    typeof meta.cachedContentTokenCount === 'number'
      ? meta.cachedContentTokenCount
      : 0

  return {
    inputTokens: Math.max(0, promptTokens - cachedTokens),
    outputTokens: Math.max(0, candidatesTokens + thoughtsTokens),
    cacheReadInputTokens: Math.max(0, cachedTokens),
  }
}

/**
 * Translates a non-streaming Google Gemini `GenerateContentResponse` JSON
 * payload into an Anthropic `BetaMessage`.
 */
export function geminiResponseToBetaMessage(
  json: Record<string, unknown>,
  fallbackModel: string,
): BetaMessage {
  const id =
    typeof json.responseId === 'string' && json.responseId.length > 0
      ? json.responseId
      : `msg_${randomUUID()}`
  const model =
    typeof json.modelVersion === 'string' && json.modelVersion.length > 0
      ? json.modelVersion
      : fallbackModel

  const candidates = Array.isArray(json.candidates) ? json.candidates : []
  const firstCandidate =
    candidates[0] && typeof candidates[0] === 'object'
      ? (candidates[0] as Record<string, unknown>)
      : undefined
  const candidateContent =
    firstCandidate?.content && typeof firstCandidate.content === 'object'
      ? (firstCandidate.content as Record<string, unknown>)
      : undefined
  const parts = Array.isArray(candidateContent?.parts)
    ? candidateContent.parts
    : []

  const content: BetaContentBlock[] = []
  let sawFunctionCall = false

  parts.forEach((rawPart, idx) => {
    if (!rawPart || typeof rawPart !== 'object') return
    const part = rawPart as Record<string, unknown>

    if (part.thought === true && typeof part.text === 'string') {
      const signature =
        typeof part.thoughtSignature === 'string' ? part.thoughtSignature : ''
      content.push({
        type: 'thinking',
        thinking: part.text,
        signature,
      })
      return
    }

    if (part.functionCall && typeof part.functionCall === 'object') {
      sawFunctionCall = true
      const fc = part.functionCall as Record<string, unknown>
      const callId =
        typeof fc.id === 'string' && fc.id.length > 0
          ? fc.id
          : `toolu_gemini_${idx}_${randomUUID().slice(0, 8)}`
      const name =
        typeof fc.name === 'string' && fc.name.length > 0
          ? fc.name
          : 'unknown_tool'
      const input =
        fc.args && typeof fc.args === 'object' && !Array.isArray(fc.args)
          ? (fc.args as Record<string, unknown>)
          : {}
      content.push({
        type: 'tool_use',
        id: callId,
        name,
        input,
      })
      return
    }

    if (typeof part.text === 'string' && part.text.length > 0) {
      content.push({
        type: 'text',
        text: part.text,
        citations: null,
      })
    }
  })

  const parsedUsage = parseGeminiUsageMetadata(json.usageMetadata)

  return {
    id,
    type: 'message',
    role: 'assistant',
    model,
    container: null,
    content,
    stop_reason: mapGeminiFinishReason(
      firstCandidate?.finishReason,
      sawFunctionCall,
    ),
    stop_sequence: null,
    usage: buildNormalizedBetaUsage(parsedUsage),
  }
}
