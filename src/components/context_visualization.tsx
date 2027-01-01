import React, { useMemo } from 'react'
import { Box } from '../ink/components/box.js'
import {
  AUTOCOMPACT_RESERVE_TOKENS,
  buildContextGrid,
  type ContextBreakdownResult,
  type ContextCategoryBreakdown,
} from '../utilities/analyze_context.js'
import { COMPACT_MAX_OUTPUT_TOKENS } from '../utilities/context.js'
import { analyzeContext } from '../utilities/context_analysis.js'
import { formatTokens } from '../utilities/format.js'
import { Dialog } from './design_system/dialog.js'
import { ThemedText } from './design_system/themed_text.js'

const RESERVED_CATEGORY_NAME = 'Autocompact buffer'

export type ContextVisualizationProps = {
  breakdown?: ContextBreakdownResult
  usedTokens?: number
  contextWindow?: number
  messageCount?: number
  toolCount?: number
  model?: string
  onClose?: () => void
}

function buildFallbackBreakdown(props: {
  usedTokens: number
  contextWindow: number
  toolCount: number
  model: string
}): ContextBreakdownResult {
  const safeWindow = Math.max(1, props.contextWindow)
  const bufferTokens = Math.min(
    Math.floor(safeWindow * 0.2),
    COMPACT_MAX_OUTPUT_TOKENS + AUTOCOMPACT_RESERVE_TOKENS,
  )
  const freeTokens = Math.max(0, safeWindow - props.usedTokens - bufferTokens)
  const pct = (t: number) => Math.round((t / safeWindow) * 1000) / 10
  const categories: ContextCategoryBreakdown[] = [
    {
      name: 'Messages',
      tokens: props.usedTokens,
      percentage: pct(props.usedTokens),
      color: 'claude',
    },
    {
      name: RESERVED_CATEGORY_NAME,
      tokens: bufferTokens,
      percentage: pct(bufferTokens),
      color: 'inactive',
    },
    {
      name: 'Free space',
      tokens: freeTokens,
      percentage: pct(freeTokens),
      color: 'subtle',
    },
  ]
  return {
    model: props.model,
    contextWindow: safeWindow,
    totalTokens: props.usedTokens,
    freeTokens,
    autocompactBufferTokens: bufferTokens,
    percentage: Math.min(100, Math.round((props.usedTokens / safeWindow) * 100)),
    categories,
    gridRows: buildContextGrid(categories, safeWindow),
    messageStats: {
      ...analyzeContext([]),
      total: props.usedTokens,
    },
    memoryFiles: [],
    mcpTools: [],
    memoryFileCount: 0,
    toolCount: props.toolCount,
  }
}

/**
 * `v1`-parity `/context` 10x10 2D colored Unicode grid (`⛁`, `⛀`, `⛝`, `⛶`)
 * paired with a right-hand category legend and loaded MCP / Memory breakdown.
 */
export function ContextVisualization({
  breakdown,
  usedTokens = 0,
  contextWindow = 200_000,
  messageCount = 0,
  toolCount = 0,
  model = 'default',
  onClose,
}: ContextVisualizationProps): React.ReactNode {
  const data = useMemo<ContextBreakdownResult>(() => {
    if (breakdown) {
      if (usedTokens > breakdown.totalTokens) {
        const extra = usedTokens - breakdown.totalTokens
        const updatedCategories = breakdown.categories.map(cat => {
          if (cat.name === 'Messages') {
            const nextTokens = cat.tokens + extra
            return {
              ...cat,
              tokens: nextTokens,
              percentage:
                breakdown.contextWindow > 0
                  ? Math.round((nextTokens / breakdown.contextWindow) * 1000) /
                    10
                  : 0,
            }
          }
          if (cat.name === 'Free space') {
            const nextFree = Math.max(0, cat.tokens - extra)
            return {
              ...cat,
              tokens: nextFree,
              percentage:
                breakdown.contextWindow > 0
                  ? Math.round((nextFree / breakdown.contextWindow) * 1000) / 10
                  : 0,
            }
          }
          return cat
        })
        return {
          ...breakdown,
          totalTokens: usedTokens,
          freeTokens: Math.max(0, breakdown.freeTokens - extra),
          percentage:
            breakdown.contextWindow > 0
              ? Math.min(
                  100,
                  Math.round((usedTokens / breakdown.contextWindow) * 100),
                )
              : 0,
          categories: updatedCategories,
          gridRows: buildContextGrid(
            updatedCategories,
            breakdown.contextWindow,
          ),
        }
      }
      return breakdown
    }
    return buildFallbackBreakdown({
      usedTokens,
      contextWindow,
      toolCount,
      model,
    })
  }, [breakdown, contextWindow, model, toolCount, usedTokens])

  const visibleCategories = data.categories.filter(
    c =>
      c.tokens > 0 &&
      c.name !== 'Free space' &&
      c.name !== RESERVED_CATEGORY_NAME,
  )
  const freeCategory = data.categories.find(c => c.name === 'Free space')
  const autocompactCategory = data.categories.find(
    c => c.name === RESERVED_CATEGORY_NAME,
  )

  return (
    <Dialog
      title="Context Usage"
      overlayId="context-viz"
      dismissOnEnter={true}
      onCancel={onClose}
    >
      <Box flexDirection="column" gap={1}>
        <Box
          flexDirection="row"
          flexWrap="wrap"
          gap={2}
        >
          {/* 10x10 2D Unicode context grid */}
          <Box flexDirection="column" flexShrink={0}>
            {data.gridRows.map((row, rIdx) => (
              <Box key={rIdx} flexDirection="row">
                {row.map((sq, cIdx) => {
                  if (sq.categoryName === 'Free space') {
                    return (
                      <ThemedText key={cIdx} dimColor>
                        {'\u26F6 '}
                      </ThemedText>
                    )
                  }
                  if (sq.categoryName === RESERVED_CATEGORY_NAME) {
                    return (
                      <ThemedText key={cIdx} color={sq.color}>
                        {'\u26DD '}
                      </ThemedText>
                    )
                  }
                  return (
                    <ThemedText key={cIdx} color={sq.color}>
                      {sq.squareFullness >= 0.7 ? '\u26C1 ' : '\u26C0 '}
                    </ThemedText>
                  )
                })}
              </Box>
            ))}
          </Box>

          {/* Right-hand legend */}
          <Box flexDirection="column" flexShrink={1}>
            <ThemedText dimColor wrap="truncate-end">
              {data.model} · {formatTokens(data.totalTokens)}/
              {formatTokens(data.contextWindow)} tokens ({data.percentage}%)
            </ThemedText>
            <ThemedText dimColor>
              Messages: {messageCount} · Tools: {data.toolCount}
            </ThemedText>
            <ThemedText> </ThemedText>
            <ThemedText dimColor italic>
              Estimated usage by category
            </ThemedText>

            {visibleCategories.map((cat, idx) => (
              <Box key={idx} flexDirection="row">
                <ThemedText color={cat.color}>{'\u26C1'}</ThemedText>
                <ThemedText> {cat.name}: </ThemedText>
                <ThemedText dimColor>
                  {formatTokens(cat.tokens)} tokens ({cat.percentage.toFixed(1)}
                  %)
                </ThemedText>
              </Box>
            ))}

            {freeCategory && freeCategory.tokens > 0 ? (
              <Box flexDirection="row">
                <ThemedText dimColor>{'\u26F6'}</ThemedText>
                <ThemedText> Free space: </ThemedText>
                <ThemedText dimColor>
                  {formatTokens(freeCategory.tokens)} (
                  {freeCategory.percentage.toFixed(1)}%)
                </ThemedText>
              </Box>
            ) : null}

            {autocompactCategory && autocompactCategory.tokens > 0 ? (
              <Box flexDirection="row">
                <ThemedText color={autocompactCategory.color}>
                  {'\u26DD'}
                </ThemedText>
                <ThemedText dimColor> {autocompactCategory.name}: </ThemedText>
                <ThemedText dimColor>
                  {formatTokens(autocompactCategory.tokens)} tokens (
                  {autocompactCategory.percentage.toFixed(1)}%)
                </ThemedText>
              </Box>
            ) : null}
          </Box>
        </Box>

        {data.mcpTools.length > 0 ? (
          <Box flexDirection="column">
            <Box flexDirection="row">
              <ThemedText bold>MCP tools</ThemedText>
              <ThemedText dimColor> · /mcp</ThemedText>
            </Box>
            {data.mcpTools.slice(0, 6).map((tool, i) => (
              <Box key={i} flexDirection="row">
                <ThemedText>└ {tool.name}: </ThemedText>
                <ThemedText dimColor>
                  {formatTokens(tool.tokens)} tokens
                </ThemedText>
              </Box>
            ))}
            {data.mcpTools.length > 6 ? (
              <ThemedText dimColor>
                └ …and {data.mcpTools.length - 6} more
              </ThemedText>
            ) : null}
          </Box>
        ) : null}

        {data.memoryFiles.length > 0 ? (
          <Box flexDirection="column">
            <Box flexDirection="row">
              <ThemedText bold>Memory files</ThemedText>
              <ThemedText dimColor> · /memory</ThemedText>
            </Box>
            {data.memoryFiles.slice(0, 5).map((file, i) => (
              <Box key={i} flexDirection="row">
                <ThemedText>└ {file.name}: </ThemedText>
                <ThemedText dimColor>
                  {formatTokens(file.tokens)} tokens
                </ThemedText>
              </Box>
            ))}
            {data.memoryFiles.length > 5 ? (
              <ThemedText dimColor>
                └ …and {data.memoryFiles.length - 5} more
              </ThemedText>
            ) : null}
          </Box>
        ) : null}

        {data.agents && data.agents.length > 0 ? (
          <Box flexDirection="column">
            <Box flexDirection="row">
              <ThemedText bold>Custom agents</ThemedText>
              <ThemedText dimColor> · /agents</ThemedText>
            </Box>
            {data.agents.slice(0, 5).map((ag, i) => (
              <Box key={i} flexDirection="row">
                <ThemedText>└ {ag.name}: </ThemedText>
                <ThemedText dimColor>
                  {formatTokens(ag.tokens)} tokens
                </ThemedText>
              </Box>
            ))}
            {data.agents.length > 5 ? (
              <ThemedText dimColor>
                └ …and {data.agents.length - 5} more
              </ThemedText>
            ) : null}
          </Box>
        ) : null}

        {data.skills && data.skills.length > 0 ? (
          <Box flexDirection="column">
            <Box flexDirection="row">
              <ThemedText bold>Skills</ThemedText>
              <ThemedText dimColor> · /skills</ThemedText>
            </Box>
            {data.skills.slice(0, 5).map((sk, i) => (
              <Box key={i} flexDirection="row">
                <ThemedText>└ {sk.name}: </ThemedText>
                <ThemedText dimColor>
                  {formatTokens(sk.tokens)} tokens
                </ThemedText>
              </Box>
            ))}
            {data.skills.length > 5 ? (
              <ThemedText dimColor>
                └ …and {data.skills.length - 5} more
              </ThemedText>
            ) : null}
          </Box>
        ) : null}

        {data.percentage >= 70 ? (
          <ThemedText color="warning">
            Tip: Context window is {data.percentage}% full — run /compact to
            summarize older turns.
          </ThemedText>
        ) : null}
      </Box>
    </Dialog>
  )
}
