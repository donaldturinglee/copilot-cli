/**
 * Detailed `/context` window breakdown (`analyzeContextBreakdown`): computes
 * system prompt, system tools, MCP tools, memory files, conversation messages,
 * autocompact buffer, free space token categories, and a 10x10 visualization grid.
 */

import type { ColorValue } from '../ink/styles.js'
import { roughTokenCountEstimation } from '../services/token_estimation.js'
import type { Tool } from '../types/forward.js'
import type { Message } from '../types/message.js'
import { getMemoryFiles } from './claudemd.js'
import {
  COMPACT_MAX_OUTPUT_TOKENS,
  getContextWindowForModel,
} from './context.js'
import { analyzeContext, type TokenStats } from './context_analysis.js'
import { getMainLoopModel } from './model/model.js'
import { jsonStringify } from './slow_operations.js'

export const TOOL_TOKEN_COUNT_OVERHEAD = 500
export const AUTOCOMPACT_RESERVE_TOKENS = 13_000
export const CONTEXT_GRID_SIZE = 10

export interface ContextCategoryBreakdown {
  name: string
  tokens: number
  percentage: number
  color: ColorValue
}

export interface ContextGridSquare {
  categoryName: string
  color: ColorValue
  squareFullness: number
}

export interface ContextItemTokenEntry {
  name: string
  tokens: number
}

export interface ContextBreakdownResult {
  model: string
  contextWindow: number
  totalTokens: number
  freeTokens: number
  autocompactBufferTokens: number
  percentage: number
  categories: ContextCategoryBreakdown[]
  gridRows: ContextGridSquare[][]
  messageStats: TokenStats
  memoryFiles: ContextItemTokenEntry[]
  mcpTools: ContextItemTokenEntry[]
  agents?: ContextItemTokenEntry[]
  skills?: ContextItemTokenEntry[]
  memoryFileCount: number
  toolCount: number
}

/**
 * Builds a 10x10 (`CONTEXT_GRID_SIZE` x `CONTEXT_GRID_SIZE` = 100 cells) grid
 * representing 100% of the model's context window across categories.
 */
export function buildContextGrid(
  categories: readonly ContextCategoryBreakdown[],
  contextWindow: number,
): ContextGridSquare[][] {
  const totalCells = CONTEXT_GRID_SIZE * CONTEXT_GRID_SIZE
  const safeWindow = Math.max(1, contextWindow)
  const tokensPerCell = safeWindow / totalCells

  const activeCategories = categories.filter(
    c =>
      c.tokens > 0 &&
      c.name !== 'Free space' &&
      c.name !== 'Autocompact buffer',
  )
  const autocompactCat = categories.find(c => c.name === 'Autocompact buffer')

  const cells: ContextGridSquare[] = []

  // Allocate active categories proportionally at the start of the 100-cell grid
  for (const cat of activeCategories) {
    if (cells.length >= totalCells) break
    const exactCells = cat.tokens / tokensPerCell
    const fullCount = Math.floor(exactCells)
    const remainder = exactCells - fullCount

    for (let i = 0; i < fullCount && cells.length < totalCells; i++) {
      cells.push({
        categoryName: cat.name,
        color: cat.color,
        squareFullness: 1,
      })
    }
    if (
      (remainder >= 0.15 || (fullCount === 0 && cat.tokens > 0)) &&
      cells.length < totalCells
    ) {
      cells.push({
        categoryName: cat.name,
        color: cat.color,
        squareFullness: Math.max(0.25, remainder),
      })
    }
  }

  // Reserve tail cells for Autocompact buffer
  const reservedCount = autocompactCat
    ? Math.min(
        Math.max(0, totalCells - cells.length),
        Math.max(1, Math.round(autocompactCat.tokens / tokensPerCell)),
      )
    : 0

  const freeCount = Math.max(0, totalCells - cells.length - reservedCount)
  for (let i = 0; i < freeCount; i++) {
    cells.push({
      categoryName: 'Free space',
      color: 'subtle',
      squareFullness: 0,
    })
  }

  for (let i = 0; i < reservedCount && cells.length < totalCells; i++) {
    cells.push({
      categoryName: 'Autocompact buffer',
      color: autocompactCat?.color ?? 'inactive',
      squareFullness: 1,
    })
  }

  while (cells.length < totalCells) {
    cells.push({
      categoryName: 'Free space',
      color: 'subtle',
      squareFullness: 0,
    })
  }

  const rows: ContextGridSquare[][] = []
  for (let r = 0; r < CONTEXT_GRID_SIZE; r++) {
    rows.push(
      cells.slice(r * CONTEXT_GRID_SIZE, (r + 1) * CONTEXT_GRID_SIZE),
    )
  }
  return rows
}

/**
 * Computes a complete category-by-category context window usage breakdown for
 * the `/context` slash command and 10x10 visualization panel.
 */
export async function analyzeContextBreakdown(params: {
  messages: readonly Message[]
  tools?: readonly Tool[]
  systemPrompt?: readonly string[]
  model?: string
  agents?: ReadonlyArray<{
    agentType: string
    whenToUse?: string
    getSystemPrompt?: () => string
  }>
  skills?: ReadonlyArray<{
    name: string
    description?: string
  }>
}): Promise<ContextBreakdownResult> {
  const model = params.model ?? getMainLoopModel()
  const contextWindow = getContextWindowForModel(model)
  const messageStats = analyzeContext(params.messages)

  const systemPromptTokens = params.systemPrompt
    ? roughTokenCountEstimation(params.systemPrompt.join('\n'))
    : 2_800 // Baseline system instructions estimate when prompt array isn't passed

  const tools = params.tools ?? []
  let rawSystemToolTokens = 0
  const mcpToolEntries: ContextItemTokenEntry[] = []
  let mcpToolTokens = 0

  for (const tool of tools) {
    const isMcp =
      Boolean((tool as { isMcp?: boolean }).isMcp) ||
      tool.name.startsWith('mcp__')
    const est = roughTokenCountEstimation(
      `${tool.name}:${String((tool as { searchHint?: unknown }).searchHint ?? '')}:${jsonStringify((tool as { inputJSONSchema?: unknown }).inputJSONSchema ?? {})}`,
    )
    if (isMcp) {
      mcpToolTokens += est
      mcpToolEntries.push({ name: tool.name, tokens: est })
    } else {
      rawSystemToolTokens += est
    }
  }

  const systemToolTokens =
    rawSystemToolTokens > 0
      ? Math.max(
          0,
          rawSystemToolTokens -
            Math.min(rawSystemToolTokens, TOOL_TOKEN_COUNT_OVERHEAD),
        )
      : 0

  const loadedMemory = await getMemoryFiles().catch(() => [])
  const memoryEntries: ContextItemTokenEntry[] = loadedMemory.map(file => ({
    name: file.path,
    tokens: roughTokenCountEstimation(file.content),
  }))
  const memoryTokens = memoryEntries.reduce((sum, f) => sum + f.tokens, 0)

  const autocompactBufferTokens =
    COMPACT_MAX_OUTPUT_TOKENS + AUTOCOMPACT_RESERVE_TOKENS
  const totalTokens =
    systemPromptTokens +
    systemToolTokens +
    mcpToolTokens +
    memoryTokens +
    messageStats.total
  const freeTokens = Math.max(
    0,
    contextWindow - totalTokens - autocompactBufferTokens,
  )

  const pct = (tokens: number): number =>
    contextWindow > 0 ? Math.round((tokens / contextWindow) * 1000) / 10 : 0

  const categories: ContextCategoryBreakdown[] = [
    {
      name: 'System prompt',
      tokens: systemPromptTokens,
      percentage: pct(systemPromptTokens),
      color: 'claude',
    },
    {
      name: 'System tools',
      tokens: systemToolTokens,
      percentage: pct(systemToolTokens),
      color: 'suggestion',
    },
    ...(mcpToolTokens > 0
      ? [
          {
            name: 'MCP tools',
            tokens: mcpToolTokens,
            percentage: pct(mcpToolTokens),
            color: 'permission' as ColorValue,
          },
        ]
      : []),
    {
      name: 'Memory files',
      tokens: memoryTokens,
      percentage: pct(memoryTokens),
      color: 'warning',
    },
    {
      name: 'Messages',
      tokens: messageStats.total,
      percentage: pct(messageStats.total),
      color: 'success',
    },
    {
      name: 'Autocompact buffer',
      tokens: autocompactBufferTokens,
      percentage: pct(autocompactBufferTokens),
      color: 'inactive',
    },
    {
      name: 'Free space',
      tokens: freeTokens,
      percentage: pct(freeTokens),
      color: 'subtle',
    },
  ]

  const percentage =
    contextWindow > 0
      ? Math.min(100, Math.round((totalTokens / contextWindow) * 100))
      : 0

  const agentEntries: ContextItemTokenEntry[] = (params.agents ?? []).map(
    ag => ({
      name: ag.agentType,
      tokens: roughTokenCountEstimation(
        `${ag.agentType}:${ag.whenToUse ?? ''}`,
      ),
    }),
  )
  const skillEntries: ContextItemTokenEntry[] = (params.skills ?? []).map(
    sk => ({
      name: sk.name,
      tokens: roughTokenCountEstimation(
        `${sk.name}:${sk.description ?? ''}`,
      ),
    }),
  )

  return {
    model,
    contextWindow,
    totalTokens,
    freeTokens,
    autocompactBufferTokens,
    percentage,
    categories,
    gridRows: buildContextGrid(categories, contextWindow),
    messageStats,
    memoryFiles: memoryEntries,
    mcpTools: mcpToolEntries.sort((a, b) => b.tokens - a.tokens),
    agents: agentEntries.sort((a, b) => b.tokens - a.tokens),
    skills: skillEntries.sort((a, b) => b.tokens - a.tokens),
    memoryFileCount: memoryEntries.length,
    toolCount: tools.length,
  }
}
