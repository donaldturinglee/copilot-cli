import React, { useMemo } from 'react'
import {
  getProviderDefinition,
  resolveActiveProviderState,
} from '../../commands/provider/index.js'
import {
  formatCost,
  getModelUsage,
  getTotalApiDuration,
  getTotalCacheCreationInputTokens,
  getTotalCacheReadInputTokens,
  getTotalCost,
  getTotalDuration,
  getTotalInputTokens,
  getTotalLinesAdded,
  getTotalLinesRemoved,
  getTotalOutputTokens,
} from '../../cost_tracker.js'
import { useTerminalSize } from '../../hooks/use_terminal_size.js'
import { Box } from '../../ink/components/box.js'
import { useAppState } from '../../state/app_state.js'
import type { LocalJsxCommandContext } from '../../types/command.js'
import { getContextWindowForModel } from '../../utilities/context.js'
import { analyzeContext } from '../../utilities/context_analysis.js'
import { formatDuration, formatNumber, formatTokens } from '../../utilities/format.js'
import {
  getCanonicalName,
  getDefaultMainLoopModel,
} from '../../utilities/model/model.js'
import { ProgressBar } from '../design_system/progress_bar.js'
import { ThemedText } from '../design_system/themed_text.js'

export type LimitBarProps = {
  title: string
  ratio: number
  maxWidth: number
  rightLabel?: string
  subtext?: string
  fillColor?: 'rate_limit_fill' | 'claude' | 'suggestion' | 'warning' | 'error'
}

export function LimitBar({
  title,
  ratio,
  maxWidth,
  rightLabel,
  subtext,
  fillColor = 'rate_limit_fill',
}: LimitBarProps): React.ReactNode {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0))
  const usedText = rightLabel ?? `${Math.floor(clamped * 100)}% used`
  const maxBarWidth = 50
  const usedLabelSpace = 14

  if (maxWidth >= maxBarWidth + usedLabelSpace) {
    return (
      <Box flexDirection="column">
        <ThemedText bold>{title}</ThemedText>
        <Box flexDirection="row" gap={1}>
          <ProgressBar
            ratio={clamped}
            width={maxBarWidth}
            fillColor={fillColor}
            emptyColor="rate_limit_empty"
          />
          <ThemedText>{usedText}</ThemedText>
        </Box>
        {subtext ? <ThemedText dimColor>{subtext}</ThemedText> : null}
      </Box>
    )
  }

  return (
    <Box flexDirection="column">
      <ThemedText>
        <ThemedText bold>{title}</ThemedText>
        {subtext ? (
          <ThemedText dimColor> · {subtext}</ThemedText>
        ) : null}
      </ThemedText>
      <ProgressBar
        ratio={clamped}
        width={Math.max(16, maxWidth)}
        fillColor={fillColor}
        emptyColor="rate_limit_empty"
      />
      <ThemedText>{usedText}</ThemedText>
    </Box>
  )
}

export type UsageTabProps = {
  context?: LocalJsxCommandContext
}

export function UsageTab({ context }: UsageTabProps): React.ReactNode {
  const { columns } = useTerminalSize()
  const maxWidth = Math.min(Math.max(24, columns - 6), 80)

  const mainLoopModel = useAppState(s => s.mainLoopModel)
  const sessionModel = useAppState(s => s.mainLoopModelForSession)
  const activeModel =
    sessionModel ?? mainLoopModel ?? getDefaultMainLoopModel()

  const providerState = useMemo(
    () => resolveActiveProviderState(context),
    [context, mainLoopModel, sessionModel],
  )
  const providerDef = getProviderDefinition(providerState.activeProvider)

  const messages = context?.messages ?? []
  const messageTokenStats = useMemo(() => analyzeContext(messages), [messages])

  const inputTokens = getTotalInputTokens()
  const outputTokens = getTotalOutputTokens()
  const cacheReadTokens = getTotalCacheReadInputTokens()
  const cacheWriteTokens = getTotalCacheCreationInputTokens()
  const totalCostUsd = getTotalCost()
  const apiDurationMs = getTotalApiDuration()
  const wallDurationMs = getTotalDuration()
  const linesAdded = getTotalLinesAdded()
  const linesRemoved = getTotalLinesRemoved()

  const contextWindow = getContextWindowForModel(activeModel)
  const estimatedContextUsed = Math.max(
    messageTokenStats.total,
    inputTokens > 0 && messages.length <= 2 ? inputTokens : messageTokenStats.total,
  )
  const contextRatio =
    contextWindow > 0 ? Math.min(1, estimatedContextUsed / contextWindow) : 0

  const rawBudgetEnv = process.env.COPILOT_CLI_MAX_BUDGET_USD
  const parsedBudget = rawBudgetEnv ? Number.parseFloat(rawBudgetEnv) : NaN
  const maxBudgetUsd =
    Number.isFinite(parsedBudget) && parsedBudget > 0 ? parsedBudget : null

  const totalPromptTokens = inputTokens + cacheReadTokens + cacheWriteTokens
  const cacheHitRatio =
    totalPromptTokens > 0 ? cacheReadTokens / totalPromptTokens : null

  const modelEntries = useMemo(() => {
    const map = getModelUsage()
    return Object.entries(map).sort(
      ([, a], [, b]) =>
        b.inputTokens + b.outputTokens - (a.inputTokens + a.outputTokens),
    )
  }, [inputTokens, outputTokens])

  const totalModelTokens = modelEntries.reduce(
    (sum, [, u]) => sum + u.inputTokens + u.outputTokens,
    0,
  )

  return (
    <Box flexDirection="column" gap={1} width="100%">
      <LimitBar
        title="Current session (context window)"
        ratio={contextRatio}
        maxWidth={maxWidth}
        fillColor={
          contextRatio >= 0.85
            ? 'error'
            : contextRatio >= 0.65
              ? 'warning'
              : 'rate_limit_fill'
        }
        subtext={`${formatTokens(estimatedContextUsed)} / ${formatTokens(contextWindow)} tokens · ${activeModel} (${providerDef?.label ?? providerState.activeProvider})`}
      />

      {maxBudgetUsd !== null ? (
        <LimitBar
          title="Session budget"
          ratio={totalCostUsd / maxBudgetUsd}
          maxWidth={maxWidth}
          fillColor={
            totalCostUsd / maxBudgetUsd >= 0.9 ? 'error' : 'rate_limit_fill'
          }
          subtext={`${formatCost(totalCostUsd, 4)} / ${formatCost(maxBudgetUsd, 2)} spent`}
        />
      ) : null}

      {cacheHitRatio !== null && (cacheReadTokens > 0 || cacheWriteTokens > 0) ? (
        <LimitBar
          title="Prompt cache efficiency"
          ratio={cacheHitRatio}
          maxWidth={maxWidth}
          rightLabel={`${Math.round(cacheHitRatio * 100)}% hit`}
          subtext={`${formatNumber(cacheReadTokens)} cache read · ${formatNumber(cacheWriteTokens)} cache write`}
        />
      ) : null}

      <Box flexDirection="column">
        <ThemedText bold>Session totals</ThemedText>
        <ThemedText>
          Cost:{' '}
          <ThemedText color="claude" bold>
            {formatCost(totalCostUsd, 4)}
          </ThemedText>
          {' · '}Tokens: {formatNumber(inputTokens)} in /{' '}
          {formatNumber(outputTokens)} out{' · '}Messages: {messages.length}
        </ThemedText>
        <ThemedText dimColor>
          Duration: {formatDuration(apiDurationMs)} API /{' '}
          {formatDuration(wallDurationMs)} wall{' · '}Code changes: +
          {linesAdded} / -{linesRemoved} lines
        </ThemedText>
      </Box>

      {modelEntries.length > 0 ? (
        <Box flexDirection="column" gap={1}>
          {modelEntries.map(([modelId, usage]) => {
            const mTokens = usage.inputTokens + usage.outputTokens
            const share =
              totalModelTokens > 0 ? mTokens / totalModelTokens : 0
            return (
              <LimitBar
                key={modelId}
                title={`Model: ${getCanonicalName(modelId)}`}
                ratio={share}
                maxWidth={maxWidth}
                rightLabel={`${Math.round(share * 100)}% share`}
                subtext={`In: ${formatNumber(usage.inputTokens)} · Out: ${formatNumber(usage.outputTokens)}${
                  usage.cacheReadInputTokens > 0
                    ? ` · Cache: ${formatNumber(usage.cacheReadInputTokens)}`
                    : ''
                } · ${formatCost(usage.costUsd, 4)}`}
              />
            )
          })}
        </Box>
      ) : null}

      <ThemedText dimColor>
        Tab/←/→ to switch tabs · Esc to cancel
      </ThemedText>
    </Box>
  )
}
