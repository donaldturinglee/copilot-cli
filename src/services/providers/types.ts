/**
 * Universal Multi-Vendor LLM Provider Adapter contracts, normalized request
 * schemas, protocol family identifiers, and model discovery descriptors.
 */

import type {
  BetaMessage,
  BetaRawMessageStreamEvent,
  BetaToolChoice,
} from '@anthropic-ai/sdk/resources/beta/messages/messages.mjs'
import type { MessageParam } from '@anthropic-ai/sdk/resources/messages.mjs'
import type { ThinkingConfig } from '../../utilities/thinking.js'

export type VendorProviderId =
  | 'firstParty'
  | 'anthropic'
  | 'bedrock'
  | 'vertex'
  | 'foundry'
  | 'openai'
  | 'openrouter'
  | 'gemini'
  | 'ollama'
  | 'lmstudio'
  | 'vllm'
  | 'local'

export type NonAnthropicProviderId =
  | 'openai'
  | 'openrouter'
  | 'gemini'
  | 'ollama'
  | 'lmstudio'
  | 'vllm'
  | 'local'

export type OpenAiCompatibleProviderId = Exclude<
  NonAnthropicProviderId,
  'gemini'
>

export type LocalProviderId = 'ollama' | 'lmstudio' | 'vllm' | 'local'

export type ProviderProtocolFamily =
  | 'anthropic-messages'
  | 'openai-chat'
  | 'gemini-generate-content'

export interface ProviderEndpointConfig {
  provider: VendorProviderId
  family: ProviderProtocolFamily
  modelId: string
  baseUrl: string
  apiKey?: string
  requiresApiKey: boolean
  headers?: Record<string, string>
}

export interface NormalizedToolSchema {
  name: string
  description?: string
  input_schema: Record<string, unknown>
}

export interface NormalizedLlmRequest {
  model: string
  systemPrompt: string
  messages: MessageParam[]
  tools: NormalizedToolSchema[]
  toolChoice?: BetaToolChoice
  maxOutputTokens: number
  temperature?: number
  stopSequences?: string[]
  thinkingConfig?: ThinkingConfig
  effort?: 'low' | 'medium' | 'high' | 'max'
  outputFormat?: { type: 'json_schema'; schema: Record<string, unknown> }
  extraBody?: Record<string, unknown>
}

export interface ProviderTransportOptions {
  endpoint: ProviderEndpointConfig
  signal?: AbortSignal
  fetchOverride?: typeof fetch
  timeoutMs?: number
}

export interface DiscoveredModelInfo {
  id: string
  provider: VendorProviderId
  displayName?: string
  contextWindow?: number
  maxOutputTokens?: number
  family?: string
  sizeBytes?: number
  modifiedAt?: string
}

export interface ProviderDescriptor {
  id: VendorProviderId
  label: string
  family: ProviderProtocolFamily
  defaultBaseUrl: string
  apiKeyEnvVars: readonly string[]
  baseUrlEnvVars: readonly string[]
  defaultModel: string
  smallFastModel: string
  requiresApiKey: boolean
  isLocal: boolean
}

export interface LlmProviderAdapter {
  readonly id: NonAnthropicProviderId
  readonly family: ProviderProtocolFamily
  streamChat(
    req: NormalizedLlmRequest,
    opts: ProviderTransportOptions,
  ): Promise<{
    stream: AsyncIterable<BetaRawMessageStreamEvent>
    requestId?: string
    response: Response
  }>
  completeChat(
    req: NormalizedLlmRequest,
    opts: ProviderTransportOptions,
  ): Promise<{
    data: BetaMessage
    requestId?: string
    headers: Headers
  }>
  listModels(opts: ProviderTransportOptions): Promise<DiscoveredModelInfo[]>
  verifyCredentials(opts: ProviderTransportOptions): Promise<boolean>
}
