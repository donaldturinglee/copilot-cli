/**
 * Barrel exports for Universal Multi-Vendor LLM Provider Adapters & Protocol Translators.
 */

export {
  ANTHROPIC_API_VERSION,
  AnthropicProviderAdapter,
  buildAnthropicHeaders,
  buildAnthropicRequestBody,
  resolveAnthropicApiUrl,
} from './anthropic_adapter.js'
export { GeminiProviderAdapter } from './gemini_adapter.js'
export {
  LocalProviderAdapter,
  type LocalProviderHealthResult,
  probeLocalProviderHealth,
} from './local_adapter.js'
export {
  buildNormalizedBetaUsage,
  type GeminiContentTurn,
  geminiResponseToBetaMessage,
  isOpenAiReasoningModel,
  mapGeminiFinishReason,
  mapOpenAiFinishReason,
  type OpenAiChatMessage,
  openAiCompletionToBetaMessage,
  type OpenAiContentPart,
  type OpenAiToolCall,
  type OpenAiToolChoice,
  type OpenAiToolDefinition,
  parseGeminiUsageMetadata,
  parseOpenAiUsage,
  sanitizeJsonSchemaForGemini,
  sanitizeJsonSchemaForOpenAi,
  serializeToolResultContent,
  toGeminiRequestPayload,
  toOpenAiMessages,
  toOpenAiToolChoice,
  toOpenAiTools,
} from './message_translation.js'
export {
  buildOpenAiChatRequestBody,
  OpenAiCompatibleProviderAdapter,
} from './openai_adapter.js'
export {
  getAnthropicProviderAdapter,
  getNonAnthropicProviderAdapter,
  getProviderAdapter,
  getProviderDescriptor,
  isNonAnthropicProvider,
  isVendorProviderId,
  PROVIDER_DESCRIPTORS,
} from './registry.js'
export {
  executeProviderFetch,
  normalizeProviderAbortError,
  parseSseStream,
  type SseEvent,
  throwProviderHttpError,
} from './sse_parser.js'
export type {
  DiscoveredModelInfo,
  LlmProviderAdapter,
  LocalProviderId,
  NonAnthropicProviderId,
  NormalizedLlmRequest,
  NormalizedToolSchema,
  OpenAiCompatibleProviderId,
  ProviderDescriptor,
  ProviderEndpointConfig,
  ProviderProtocolFamily,
  ProviderTransportOptions,
  VendorProviderId,
} from './types.js'
