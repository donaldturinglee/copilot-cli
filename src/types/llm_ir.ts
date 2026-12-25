/**
 * Vendor-neutral LLM Intermediate Representation (IR) message blocks, usage
 * accounting, tool schemas, streaming events, and transport error classes.
 *
 * Replaces external vendor SDK type/error couplings so every provider adapter
 * (`anthropic`, `openai`, `openrouter`, `gemini`, `ollama`, `lmstudio`, `vllm`,
 * `local`) and internal CLI subsystem shares a single self-contained contract.
 */

export type LlmRole = 'user' | 'assistant'

export interface LlmCacheControl {
  type: 'ephemeral'
  ttl?: '5m' | '1h'
  scope?: 'global' | 'org'
}

export interface LlmCitationLocation {
  type: string
  cited_text?: string
  document_index?: number
  document_title?: string | null
  start_char_index?: number
  end_char_index?: number
  start_page_number?: number
  end_page_number?: number
  start_block_index?: number
  end_block_index?: number
  url?: string
  title?: string
  encrypted_index?: string
  [key: string]: unknown
}

export interface LlmTextBlock {
  type: 'text'
  text: string
  citations?: LlmCitationLocation[] | null
  cache_control?: LlmCacheControl | null
}

export interface LlmThinkingBlock {
  type: 'thinking'
  thinking: string
  signature?: string
  cache_control?: LlmCacheControl | null
}

export interface LlmRedactedThinkingBlock {
  type: 'redacted_thinking'
  data: string
  cache_control?: LlmCacheControl | null
}

export interface LlmBase64ImageSource {
  type: 'base64'
  media_type:
    | 'image/jpeg'
    | 'image/png'
    | 'image/gif'
    | 'image/webp'
    | (string & {})
  data: string
}

export interface LlmUrlImageSource {
  type: 'url'
  url: string
}

export type LlmImageSource = LlmBase64ImageSource | LlmUrlImageSource

export interface LlmImageBlock {
  type: 'image'
  source: LlmImageSource
  cache_control?: LlmCacheControl | null
}

export type LlmDocumentSource =
  | {
      type: 'base64'
      media_type: 'application/pdf' | (string & {})
      data: string
    }
  | {
      type: 'text'
      media_type: 'text/plain' | (string & {})
      data: string
    }
  | {
      type: 'url'
      url: string
    }
  | {
      type: 'content'
      content: string | Array<LlmTextBlock | LlmImageBlock>
    }
  | {
      type: 'file'
      file_id: string
    }

export interface LlmDocumentBlock {
  type: 'document'
  source: LlmDocumentSource
  title?: string | null
  context?: string | null
  citations?: { enabled?: boolean } | null
  cache_control?: LlmCacheControl | null
}

export interface LlmToolUseBlock {
  type: 'tool_use'
  id: string
  name: string
  input: unknown
  caller?: unknown
  cache_control?: LlmCacheControl | null
}

export interface LlmToolReferenceBlock {
  type: 'tool_reference'
  tool_name: string
  cache_control?: LlmCacheControl | null
}

export type LlmToolResultContentItem =
  | LlmTextBlock
  | LlmImageBlock
  | LlmDocumentBlock
  | LlmToolReferenceBlock

export interface LlmToolResultBlock {
  type: 'tool_result'
  tool_use_id: string
  content?: string | Array<LlmToolResultContentItem>
  is_error?: boolean
  cache_control?: LlmCacheControl | null
}

export interface LlmServerToolUseBlock {
  type: 'server_tool_use'
  id: string
  name: string
  input: unknown
  cache_control?: LlmCacheControl | null
}

export interface LlmWebSearchResultItem {
  type: 'web_search_result'
  title: string
  url: string
  encrypted_content?: string
  page_age?: string | null
}

export interface LlmWebSearchToolResultError {
  type: 'web_search_tool_result_error'
  error_code: string
}

export interface LlmWebSearchToolResultBlock {
  type: 'web_search_tool_result'
  tool_use_id: string
  content: LlmWebSearchResultItem[] | LlmWebSearchToolResultError
  cache_control?: LlmCacheControl | null
}

export interface LlmGenericCustomBlock {
  type:
    | 'mcp_tool_use'
    | 'mcp_tool_result'
    | 'advisor_tool_result'
    | 'connector_text'
    | 'code_execution_tool_result'
    | 'container_upload'
  [key: string]: unknown
}

export type LlmContentBlock =
  | LlmTextBlock
  | LlmThinkingBlock
  | LlmRedactedThinkingBlock
  | LlmImageBlock
  | LlmDocumentBlock
  | LlmToolUseBlock
  | LlmToolResultBlock
  | LlmToolReferenceBlock
  | LlmServerToolUseBlock
  | LlmWebSearchToolResultBlock
  | LlmGenericCustomBlock

export type LlmContentBlockParam = LlmContentBlock

export interface LlmMessageParam {
  role: LlmRole
  content: string | LlmContentBlockParam[]
}

export interface LlmUsage {
  input_tokens: number
  output_tokens: number
  cache_read_input_tokens?: number | null
  cache_creation_input_tokens?: number | null
  cache_creation?: {
    ephemeral_1h_input_tokens?: number
    ephemeral_5m_input_tokens?: number
  } | null
  server_tool_use?: {
    web_search_requests?: number
    web_fetch_requests?: number
  } | null
  service_tier?: 'standard' | 'priority' | 'batch' | null
  inference_geo?: string | null
  iterations?: Array<Record<string, unknown>>
  speed?: 'standard' | 'fast'
}

export type LlmStopReason =
  | 'end_turn'
  | 'max_tokens'
  | 'stop_sequence'
  | 'tool_use'
  | 'pause_turn'
  | 'refusal'
  | 'model_context_window_exceeded'
  | null

export interface LlmResponseMessage {
  id: string
  type?: 'message'
  model: string
  role: 'assistant'
  content: LlmContentBlock[]
  container?: { id: string; expires_at?: string } | null
  stop_reason: LlmStopReason
  stop_sequence?: string | null
  usage: LlmUsage
}

export interface LlmToolInputSchema {
  type: 'object'
  properties?: Record<string, unknown> | null
  required?: string[] | null
  [key: string]: unknown
}

export interface LlmCustomToolSchema {
  name: string
  description?: string
  input_schema: LlmToolInputSchema | Record<string, unknown>
  type?: 'custom' | null
  cache_control?: LlmCacheControl | null
  defer_loading?: boolean
  strict?: boolean
  [key: string]: unknown
}

export interface LlmServerToolSchema {
  type: string
  name: string
  max_uses?: number | null
  allowed_domains?: string[] | null
  blocked_domains?: string[] | null
  user_location?: Record<string, unknown> | null
  cache_control?: LlmCacheControl | null
  [key: string]: unknown
}

export type LlmToolUnion = LlmCustomToolSchema | LlmServerToolSchema

export type LlmToolChoice =
  | { type: 'auto'; disable_parallel_tool_use?: boolean }
  | { type: 'any'; disable_parallel_tool_use?: boolean }
  | { type: 'none' }
  | { type: 'tool'; name: string; disable_parallel_tool_use?: boolean }

export type LlmThinkingParam =
  | { type: 'enabled'; budget_tokens: number }
  | { type: 'disabled' }
  | { type: 'adaptive' }

export interface LlmMessageStreamParams {
  model: string
  messages: LlmMessageParam[]
  max_tokens: number
  system?: string | LlmTextBlock[]
  tools?: LlmToolUnion[]
  tool_choice?: LlmToolChoice
  thinking?: LlmThinkingParam
  temperature?: number
  top_p?: number
  top_k?: number
  stop_sequences?: string[]
  stream?: boolean
  metadata?: { user_id?: string | null; [key: string]: unknown }
  betas?: string[]
  context_management?: unknown
  output_config?: Record<string, unknown>
  speed?: 'standard' | 'fast'
  [key: string]: unknown
}

export interface LlmTextDelta {
  type: 'text_delta'
  text: string
}

export interface LlmThinkingDelta {
  type: 'thinking_delta'
  thinking: string
}

export interface LlmSignatureDelta {
  type: 'signature_delta'
  signature: string
}

export interface LlmInputJsonDelta {
  type: 'input_json_delta'
  partial_json: string
}

export interface LlmCitationsDelta {
  type: 'citations_delta'
  citation: LlmCitationLocation
}

export type LlmContentDelta =
  | LlmTextDelta
  | LlmThinkingDelta
  | LlmSignatureDelta
  | LlmInputJsonDelta
  | LlmCitationsDelta

export interface LlmMessageStartEvent {
  type: 'message_start'
  message: LlmResponseMessage
}

export interface LlmContentBlockStartEvent {
  type: 'content_block_start'
  index: number
  content_block: LlmContentBlock
}

export interface LlmContentBlockDeltaEvent {
  type: 'content_block_delta'
  index: number
  delta: LlmContentDelta
}

export interface LlmContentBlockStopEvent {
  type: 'content_block_stop'
  index: number
}

export interface LlmMessageDeltaPayload {
  stop_reason: LlmStopReason
  stop_sequence?: string | null
  container?: { id: string; expires_at?: string } | null
}

export interface LlmMessageDeltaUsage {
  output_tokens: number
  input_tokens?: number | null
  cache_read_input_tokens?: number | null
  cache_creation_input_tokens?: number | null
  server_tool_use?: {
    web_search_requests?: number
    web_fetch_requests?: number
  } | null
}

export interface LlmMessageDeltaEvent {
  type: 'message_delta'
  delta: LlmMessageDeltaPayload
  usage: LlmMessageDeltaUsage
}

export interface LlmMessageStopEvent {
  type: 'message_stop'
}

export type LlmStreamEvent =
  | LlmMessageStartEvent
  | LlmContentBlockStartEvent
  | LlmContentBlockDeltaEvent
  | LlmContentBlockStopEvent
  | LlmMessageDeltaEvent
  | LlmMessageStopEvent

/**
 * Lightweight mockable transport client interface used only by unit-test
 * `clientFactoryOverride` hooks.
 */
export interface LlmMockClient {
  beta: {
    messages: {
      create: (params: Record<string, unknown>, options?: Record<string, unknown>) => any
      countTokens?: (params: Record<string, unknown>, options?: Record<string, unknown>) => Promise<{ input_tokens: number }>
    }
  }
}

// =============================================================================
// Native Transport Error Hierarchy (Vendor-Neutral)
// =============================================================================

function normalizeHeaders(
  headers: Headers | Record<string, string | null | undefined> | undefined,
): Headers | undefined {
  if (!headers) {
    return undefined
  }
  if (headers instanceof Headers) {
    return headers
  }
  const normalized = new Headers()
  for (const [key, val] of Object.entries(headers)) {
    if (typeof val === 'string') {
      normalized.set(key, val)
    }
  }
  return normalized
}

function formatLlmApiErrorMessage(
  status: number | undefined,
  error: unknown,
  message: string | undefined,
): string {
  const errRecord =
    error && typeof error === 'object'
      ? (error as Record<string, unknown>)
      : undefined
  const bodyMsg =
    errRecord && 'message' in errRecord && errRecord.message !== undefined
      ? typeof errRecord.message === 'string'
        ? errRecord.message
        : JSON.stringify(errRecord.message)
      : error !== undefined
        ? JSON.stringify(error)
        : message

  if (status !== undefined && bodyMsg) {
    return `${status} ${bodyMsg}`
  }
  if (status !== undefined) {
    return `${status} status code (no body)`
  }
  if (bodyMsg) {
    return bodyMsg
  }
  return '(no status code or body)'
}

export class LlmApiError extends Error {
  readonly status: number | undefined
  readonly headers: Headers | undefined
  readonly error: Record<string, unknown> | undefined
  readonly request_id: string | null | undefined

  constructor(
    status: number | undefined,
    error: Record<string, unknown> | undefined,
    message: string | undefined,
    headers: Headers | Record<string, string | null | undefined> | undefined,
  ) {
    super(formatLlmApiErrorMessage(status, error, message))
    this.name = 'APIError'
    this.status = status
    this.error = error
    this.headers = normalizeHeaders(headers)
    this.request_id =
      this.headers?.get('request-id') ??
      this.headers?.get('x-request-id') ??
      undefined
  }

  static generate(
    status: number | undefined,
    errorResponse: Record<string, unknown> | undefined,
    message: string | undefined,
    headers: Headers | Record<string, string | null | undefined> | undefined,
  ): LlmApiError {
    if (status === undefined) {
      return new LlmConnectionError({
        message: message ?? 'Connection error.',
      })
    }
    return new LlmApiError(status, errorResponse, message, headers)
  }
}

export class LlmConnectionError extends LlmApiError {
  override readonly status: undefined = undefined

  constructor({
    message,
    cause,
  }: {
    message?: string | undefined
    cause?: Error | undefined
  } = {}) {
    super(undefined, undefined, message || 'Connection error.', undefined)
    this.name = 'APIConnectionError'
    if (cause) {
      this.cause = cause
    }
  }
}

export class LlmConnectionTimeoutError extends LlmConnectionError {
  constructor({ message }: { message?: string } = {}) {
    super({ message: message ?? 'Request timed out.' })
    this.name = 'APIConnectionTimeoutError'
  }
}

export class LlmUserAbortError extends LlmApiError {
  override readonly status: undefined = undefined

  constructor({ message }: { message?: string } = {}) {
    super(undefined, undefined, message || 'Request was aborted.', undefined)
    this.name = 'APIUserAbortError'
  }
}

// =============================================================================
// Block Type Guards
// =============================================================================

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

export function isLlmTextBlock(block: unknown): block is LlmTextBlock {
  return (
    isRecord(block) && block.type === 'text' && typeof block.text === 'string'
  )
}

export function isLlmThinkingBlock(block: unknown): block is LlmThinkingBlock {
  return (
    isRecord(block) &&
    block.type === 'thinking' &&
    typeof block.thinking === 'string'
  )
}

export function isLlmToolUseBlock(block: unknown): block is LlmToolUseBlock {
  return (
    isRecord(block) &&
    block.type === 'tool_use' &&
    typeof block.id === 'string' &&
    typeof block.name === 'string' &&
    'input' in block
  )
}

export function isLlmToolResultBlock(
  block: unknown,
): block is LlmToolResultBlock {
  return (
    isRecord(block) &&
    block.type === 'tool_result' &&
    typeof block.tool_use_id === 'string'
  )
}

export function extractLlmText(content: string | readonly unknown[]): string {
  if (typeof content === 'string') {
    return content
  }
  return content
    .filter(isLlmTextBlock)
    .map(block => block.text)
    .join('\n')
}

// =============================================================================
// Structural Compatibility Aliases
// =============================================================================

export type TextBlockParam = LlmTextBlock
export type ImageBlockParam = LlmImageBlock
export type DocumentBlockParam = LlmDocumentBlock
export type ToolUseBlockParam = LlmToolUseBlock
export type ToolResultBlockParam = LlmToolResultBlock
export type ContentBlockParam = LlmContentBlockParam
export type MessageParam = LlmMessageParam
export type Usage = LlmUsage
export type Message = LlmResponseMessage
export type RawMessageStreamEvent = LlmStreamEvent

export type BetaTextBlockParam = LlmTextBlock
export type BetaContentBlock = LlmContentBlock
export type BetaToolUseBlock = LlmToolUseBlock
export type BetaMessageParam = LlmMessageParam
export type BetaMessage = LlmResponseMessage
export type BetaUsage = LlmUsage
export type BetaStopReason = LlmStopReason
export type BetaToolChoice = LlmToolChoice
export type BetaToolUnion = LlmToolUnion
export type BetaMessageStreamParams = LlmMessageStreamParams
export type BetaRawMessageStreamEvent = LlmStreamEvent

export {
  LlmApiError as APIError,
  LlmConnectionError as APIConnectionError,
  LlmConnectionTimeoutError as APIConnectionTimeoutError,
  LlmUserAbortError as APIUserAbortError,
}
export type { LlmMockClient as ClientOptions }
export default LlmMockClient
