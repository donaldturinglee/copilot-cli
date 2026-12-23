/**
 * `WebSearchTool` (`WebSearch`):
 * Invokes Anthropic's server-side `web_search_20250305` tool on first-party
 * Anthropic, or executes multi-vendor external web search (`Tavily`, `Brave`,
 * `Gemini Grounding`, or keyless `DuckDuckGo HTML`) with active-model synthesis.
 */

import type { ToolResultBlockParam } from '@anthropic-ai/sdk/resources/messages.mjs'
import { z } from 'zod/v4'
import { DEFAULT_MAX_RESULT_SIZE_CHARS } from '../../constants/tool_limits.js'
import { WEB_SEARCH_TOOL_NAME } from '../../constants/tools.js'
import { queryModelWithStreaming } from '../../services/api/claude.js'
import {
  executeExternalWebSearch,
  hasCustomWebSearchBackend,
  type WebSearchHit,
} from '../../services/search/web_search_backends.js'
import { buildTool, type ToolCallProgress, type ToolUseContext } from '../../tool.js'
import { getEmptyToolPermissionContext } from '../../types/permissions.js'
import type { WebSearchProgress } from '../../types/tools.js'
import { createUserMessage, getAssistantMessageText } from '../../utilities/messages.js'
import { getMainLoopModel } from '../../utilities/model/model.js'
import {
  hasProviderCredentials,
  resolveProviderForModel,
} from '../../utilities/model/providers.js'
import { asSystemPrompt } from '../../utilities/system_prompt_type.js'
import {
  WEB_SEARCH_TOOL_DESCRIPTION,
  WEB_SEARCH_TOOL_PROMPT,
} from './prompt.js'

const WebSearchInputSchema = z.object({
  query: z.string().min(2).describe('The search query to execute'),
  allowed_domains: z
    .array(z.string())
    .optional()
    .describe('Only include search results from these domains'),
  blocked_domains: z
    .array(z.string())
    .optional()
    .describe('Never include search results from these domains'),
})

export type WebSearchInput = z.infer<typeof WebSearchInputSchema>

export interface WebSearchResultLink {
  title: string
  url: string
}

export interface WebSearchOutput {
  query: string
  results: Array<string | { tool_use_id: string; content: WebSearchResultLink[] }>
  durationSeconds: number
}

function formatSearchHitsMarkdownFallback(
  query: string,
  hits: readonly WebSearchHit[],
): string {
  const lines = hits.map((hit, index) => {
    const snippetSuffix = hit.snippet ? ` — ${hit.snippet}` : ''
    return `${index + 1}. [${hit.title}](${hit.url})${snippetSuffix}`
  })
  return `Search findings for "${query}":\n\n${lines.join('\n')}`
}

async function synthesizeExternalSearchHits(
  query: string,
  hits: readonly WebSearchHit[],
  model: string,
  signal: AbortSignal,
): Promise<string> {
  const resolved = resolveProviderForModel(model)
  if (!hasProviderCredentials(resolved.provider)) {
    return formatSearchHitsMarkdownFallback(query, hits)
  }

  const formattedContext = hits
    .map((hit, index) => {
      const snippetLine = hit.snippet ? `\n   Snippet: ${hit.snippet}` : ''
      return `${index + 1}. [${hit.title}](${hit.url})${snippetLine}`
    })
    .join('\n')

  const textChunks: string[] = []
  let sawApiError = false

  try {
    for await (const event of queryModelWithStreaming({
      messages: [
        createUserMessage({
          content: `Web search query: "${query}"\n\nSearch results:\n${formattedContext}\n\nSynthesize a concise, accurate answer grounded in these search results and cite relevant source links in Markdown.`,
        }),
      ],
      systemPrompt: asSystemPrompt([
        'You are a web search assistant. Synthesize the provided search results accurately with Markdown source links.',
      ]),
      thinkingConfig: { type: 'disabled' },
      tools: [],
      signal,
      options: {
        model,
        querySource: 'web_search_tool',
        enablePromptCaching: false,
        maxRetries: 0,
      },
    })) {
      if (event.type !== 'assistant') {
        continue
      }
      if (event.isApiErrorMessage) {
        sawApiError = true
        continue
      }
      const txt = getAssistantMessageText(event).trim()
      if (txt) {
        textChunks.push(txt)
      }
    }
  } catch (err) {
    if (signal.aborted) {
      throw err
    }
    sawApiError = true
  }

  if (!sawApiError && textChunks.length > 0) {
    return textChunks.join('\n\n')
  }
  return formatSearchHitsMarkdownFallback(query, hits)
}

export const WebSearchTool = buildTool<
  WebSearchInput,
  WebSearchOutput,
  WebSearchProgress
>({
  name: WEB_SEARCH_TOOL_NAME,
  searchHint: 'search the web for current information and documentation',
  maxResultSizeChars: DEFAULT_MAX_RESULT_SIZE_CHARS,
  shouldDefer: true,
  inputSchema: WebSearchInputSchema,

  isReadOnly: () => true,
  isConcurrencySafe: () => true,
  isDestructive: () => false,
  isOpenWorld: () => true,
  interruptBehavior: () => 'cancel',

  toAutoClassifierInput(input) {
    return input.query
  },

  userFacingName(input) {
    return input?.query ? `WebSearch(${input.query})` : WEB_SEARCH_TOOL_NAME
  },

  async description() {
    return WEB_SEARCH_TOOL_DESCRIPTION
  },

  async prompt() {
    return WEB_SEARCH_TOOL_PROMPT
  },

  async checkPermissions(input, context) {
    const permCtx =
      context.getAppState?.().toolPermissionContext ??
      getEmptyToolPermissionContext()
    if (permCtx.mode === 'bypassPermissions') {
      return {
        behavior: 'allow',
        updatedInput: input,
        decisionReason: { type: 'mode', mode: 'bypassPermissions' },
      }
    }
    return {
      behavior: 'allow',
      updatedInput: input,
      decisionReason: { type: 'other', reason: 'Read-only web search' },
    }
  },

  async validateInput(input) {
    if (input.query.trim().length < 2) {
      return {
        result: false,
        message: 'Search query must be at least 2 characters long.',
        errorCode: 1,
      }
    }
    if (
      input.allowed_domains &&
      input.allowed_domains.length > 0 &&
      input.blocked_domains &&
      input.blocked_domains.length > 0
    ) {
      return {
        result: false,
        message:
          'Cannot specify both allowed_domains and blocked_domains at the same time.',
        errorCode: 2,
      }
    }
    return { result: true }
  },

  async call(
    input,
    context: ToolUseContext,
    _canUseTool,
    _parentMessage,
    onProgress?: ToolCallProgress<WebSearchProgress>,
  ) {
    const start = Date.now()

    onProgress?.({
      toolUseId: 'web_search',
      data: { type: 'query_update', query: input.query },
    })

    const model = context.options?.mainLoopModel ?? getMainLoopModel()
    const { provider } = resolveProviderForModel(model)
    const results: WebSearchOutput['results'] = []

    if (provider === 'firstParty' && !hasCustomWebSearchBackend()) {
      const serverToolSchema: Record<string, unknown> = {
        type: 'web_search_20250305',
        name: 'web_search',
        max_uses: 8,
        ...(input.allowed_domains?.length
          ? { allowed_domains: input.allowed_domains }
          : {}),
        ...(input.blocked_domains?.length
          ? { blocked_domains: input.blocked_domains }
          : {}),
      }

      const textChunks: string[] = []

      for await (const event of queryModelWithStreaming({
        messages: [
          createUserMessage({
            content: `Perform a web search for the query: ${input.query}`,
          }),
        ],
        systemPrompt: asSystemPrompt([
          'You are a web search assistant. Perform the requested web search and summarize findings accurately with source links.',
        ]),
        thinkingConfig: { type: 'disabled' },
        tools: [],
        signal: context.abortController.signal,
        options: {
          model,
          querySource: 'web_search_tool',
          enablePromptCaching: false,
          extraToolSchemas: [serverToolSchema],
        },
      })) {
        if (event.type !== 'assistant') continue
        for (const block of event.message.content) {
          const rec = block as unknown as Record<string, unknown>
          if (
            rec.type === 'web_search_tool_result' &&
            Array.isArray(rec.content)
          ) {
            const links: WebSearchResultLink[] = []
            for (const item of rec.content) {
              if (
                item &&
                typeof item === 'object' &&
                typeof (item as { url?: unknown }).url === 'string'
              ) {
                const typed = item as { title?: string; url: string }
                links.push({
                  title: typed.title ?? typed.url,
                  url: typed.url,
                })
              }
            }
            results.push({
              tool_use_id: String(rec.tool_use_id ?? 'web_search'),
              content: links,
            })
            onProgress?.({
              toolUseId: String(rec.tool_use_id ?? 'web_search'),
              data: {
                type: 'search_results_received',
                resultCount: links.length,
                query: input.query,
              },
            })
          }
        }
        const txt = getAssistantMessageText(event).trim()
        if (txt) {
          textChunks.push(txt)
        }
      }

      if (textChunks.length > 0) {
        results.push(textChunks.join('\n\n'))
      }
    } else {
      const searchRes = await executeExternalWebSearch({
        query: input.query,
        allowedDomains: input.allowed_domains,
        blockedDomains: input.blocked_domains,
        model,
        signal: context.abortController.signal,
      })

      onProgress?.({
        toolUseId: 'web_search',
        data: {
          type: 'search_results_received',
          resultCount: searchRes.hits.length,
          query: input.query,
        },
      })

      results.push({
        tool_use_id: 'web_search_ext',
        content: searchRes.hits.map(hit => ({
          title: hit.title,
          url: hit.url,
        })),
      })

      const preSynthesized = searchRes.synthesizedAnswer?.trim()
      if (preSynthesized) {
        results.push(preSynthesized)
      } else if (searchRes.hits.length > 0) {
        const summary = await synthesizeExternalSearchHits(
          input.query,
          searchRes.hits,
          model,
          context.abortController.signal,
        )
        results.push(summary)
      }
    }

    return {
      data: {
        query: input.query,
        results,
        durationSeconds: Math.round((Date.now() - start) / 100) / 10,
      },
    }
  },

  mapToolResultToToolResultBlockParam(output, toolUseId): ToolResultBlockParam {
    const parts: string[] = [`Web search results for query: "${output.query}"`]
    for (const entry of output.results) {
      if (typeof entry === 'string') {
        parts.push(entry)
      } else if (entry.content.length > 0) {
        const linkLines = entry.content.map(
          link => `- [${link.title}](${link.url})`,
        )
        parts.push(`Links:\n${linkLines.join('\n')}`)
      }
    }
    return {
      type: 'tool_result',
      tool_use_id: toolUseId,
      content: parts.join('\n\n'),
    }
  },
})
