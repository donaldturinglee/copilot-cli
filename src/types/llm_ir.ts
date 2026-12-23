/**
 * Vendor-neutral LLM Intermediate Representation (IR) message blocks, usage
 * accounting, streaming events, and type-safe block guards/extractors.
 */

export type LlmRole = 'user' | 'assistant'

export interface LlmTextBlock {
  type: 'text'
  text: string
}

export interface LlmThinkingBlock {
  type: 'thinking'
  thinking: string
  signature?: string
}

export interface LlmRedactedThinkingBlock {
  type: 'redacted_thinking'
  data: string
}

export interface LlmBase64ImageSource {
  type: 'base64'
  media_type: string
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
}

export interface LlmToolUseBlock {
  type: 'tool_use'
  id: string
  name: string
  input: unknown
}

export interface LlmToolResultBlock {
  type: 'tool_result'
  tool_use_id: string
  content?: string | Array<LlmTextBlock | LlmImageBlock>
  is_error?: boolean
}

export type LlmContentBlock =
  | LlmTextBlock
  | LlmThinkingBlock
  | LlmRedactedThinkingBlock
  | LlmImageBlock
  | LlmToolUseBlock
  | LlmToolResultBlock

export interface LlmMessageParam {
  role: LlmRole
  content: string | LlmContentBlock[]
}

export interface LlmUsage {
  input_tokens: number
  output_tokens: number
  cache_read_input_tokens?: number | null
  cache_creation_input_tokens?: number | null
}

export type LlmStopReason =
  | 'end_turn'
  | 'max_tokens'
  | 'stop_sequence'
  | 'tool_use'
  | 'pause_turn'
  | 'refusal'
  | null

export interface LlmResponseMessage {
  id: string
  model: string
  role: 'assistant'
  content: LlmContentBlock[]
  stop_reason: LlmStopReason
  stop_sequence?: string | null
  usage: LlmUsage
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

export type LlmContentDelta =
  | LlmTextDelta
  | LlmThinkingDelta
  | LlmSignatureDelta
  | LlmInputJsonDelta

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
}

export interface LlmMessageDeltaUsage {
  output_tokens: number
  input_tokens?: number
  cache_read_input_tokens?: number | null
  cache_creation_input_tokens?: number | null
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/**
 * Returns true when `block` is a vendor-neutral `LlmTextBlock`.
 */
export function isLlmTextBlock(block: unknown): block is LlmTextBlock {
  return (
    isRecord(block) && block.type === 'text' && typeof block.text === 'string'
  )
}

/**
 * Returns true when `block` is a vendor-neutral `LlmThinkingBlock`.
 */
export function isLlmThinkingBlock(block: unknown): block is LlmThinkingBlock {
  return (
    isRecord(block) &&
    block.type === 'thinking' &&
    typeof block.thinking === 'string'
  )
}

/**
 * Returns true when `block` is a vendor-neutral `LlmToolUseBlock`.
 */
export function isLlmToolUseBlock(block: unknown): block is LlmToolUseBlock {
  return (
    isRecord(block) &&
    block.type === 'tool_use' &&
    typeof block.id === 'string' &&
    typeof block.name === 'string' &&
    'input' in block
  )
}

/**
 * Returns true when `block` is a vendor-neutral `LlmToolResultBlock`.
 */
export function isLlmToolResultBlock(
  block: unknown,
): block is LlmToolResultBlock {
  return (
    isRecord(block) &&
    block.type === 'tool_result' &&
    typeof block.tool_use_id === 'string'
  )
}

/**
 * Extracts and newline-joins all plain-text blocks from string or block-array content.
 */
export function extractLlmText(content: string | readonly unknown[]): string {
  if (typeof content === 'string') {
    return content
  }
  return content
    .filter(isLlmTextBlock)
    .map(block => block.text)
    .join('\n')
}
