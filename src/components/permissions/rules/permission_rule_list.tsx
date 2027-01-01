import React, { useEffect, useState } from 'react'
import { FIGURES } from '../../../constants/figures.js'
import { Box } from '../../../ink/components/box.js'
import { useInput } from '../../../ink/hooks/use_input.js'
import type {
  PermissionBehavior,
  PermissionRuleSource,
  PermissionRuleValue,
  PermissionUpdateDestination,
  ToolPermissionContext,
  ToolPermissionRulesBySource,
} from '../../../types/permissions.js'
import type { DeepImmutable } from '../../../types/utils.js'
import { ThemedText } from '../../design_system/themed_text.js'

export type PermissionRuleEntry = {
  behavior: 'allow' | 'deny' | 'ask'
  source: PermissionRuleSource
  rawRule: string
  toolName: string
  ruleContent?: string
}

const RULE_SOURCES_ORDER: readonly PermissionRuleSource[] = [
  'policySettings',
  'flagSettings',
  'cliArg',
  'command',
  'localSettings',
  'projectSettings',
  'userSettings',
  'session',
]

const SOURCE_BADGE_LABELS: Readonly<Record<PermissionRuleSource, string>> = {
  policySettings: 'policy',
  flagSettings: 'flag',
  cliArg: 'cli',
  command: 'command',
  localSettings: 'local',
  projectSettings: 'project',
  userSettings: 'user',
  session: 'session',
}

export function formatRuleSourceBadge(source: PermissionRuleSource): string {
  return `[${SOURCE_BADGE_LABELS[source] ?? source}]`
}

export function isRemovableRuleSource(
  source: PermissionRuleSource,
): source is PermissionUpdateDestination {
  return (
    source === 'session' ||
    source === 'localSettings' ||
    source === 'projectSettings' ||
    source === 'userSettings' ||
    source === 'cliArg'
  )
}

/**
 * Parses a rule expression such as `Read`, `Bash(npm test:*)`, or `FileEdit(src/**)`
 * into `{ toolName, ruleContent? }`.
 */
export function parseRuleExpression(expr: string): PermissionRuleValue {
  const trimmed = expr.trim()
  let openIdx = -1
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed[i] === '\\') {
      i++
      continue
    }
    if (trimmed[i] === '(') {
      openIdx = i
      break
    }
  }

  if (openIdx === -1 || !trimmed.endsWith(')')) {
    return { toolName: trimmed }
  }

  const toolName = trimmed.slice(0, openIdx).trim()
  const rawContent = trimmed.slice(openIdx + 1, -1)
  if (rawContent.length === 0) {
    return { toolName }
  }

  const unescaped = rawContent
    .replace(/\\\(/g, '(')
    .replace(/\\\)/g, ')')
    .replace(/\\\\/g, '\\')

  return {
    toolName,
    ruleContent: unescaped,
  }
}

/**
 * Formats a `PermissionRuleValue` back into canonical `Tool` or `Tool(content)` syntax.
 */
export function formatRuleExpression(val: PermissionRuleValue): string {
  const toolName = val.toolName.trim()
  if (val.ruleContent === undefined || val.ruleContent === '') {
    return toolName
  }
  const escaped = /[()]/.test(val.ruleContent)
    ? val.ruleContent.replace(/([()\\])/g, '\\$1')
    : val.ruleContent
  return `${toolName}(${escaped})`
}

function collectEntriesForMap(
  rulesBySource: DeepImmutable<ToolPermissionRulesBySource> | undefined,
  behavior: PermissionBehavior,
): PermissionRuleEntry[] {
  if (!rulesBySource) {
    return []
  }
  const entries: PermissionRuleEntry[] = []
  for (const source of RULE_SOURCES_ORDER) {
    const list = rulesBySource[source]
    if (!list) continue
    for (const rawRule of list) {
      const parsed = parseRuleExpression(rawRule)
      entries.push({
        behavior,
        source,
        rawRule,
        toolName: parsed.toolName,
        ...(parsed.ruleContent !== undefined
          ? { ruleContent: parsed.ruleContent }
          : {}),
      })
    }
  }
  return entries
}

/**
 * Collects structured rule entries across `alwaysAllowRules`, `alwaysDenyRules`,
 * and `alwaysAskRules` in source precedence order.
 */
export function collectPermissionRuleEntries(
  context: DeepImmutable<ToolPermissionContext>,
  filterBehavior?: PermissionBehavior | readonly PermissionBehavior[],
): PermissionRuleEntry[] {
  const allowedBehaviors: ReadonlySet<PermissionBehavior> =
    filterBehavior === undefined
      ? new Set<PermissionBehavior>(['allow', 'deny', 'ask'])
      : typeof filterBehavior === 'string'
        ? new Set<PermissionBehavior>([filterBehavior])
        : new Set<PermissionBehavior>(filterBehavior)

  const out: PermissionRuleEntry[] = []
  if (allowedBehaviors.has('allow')) {
    out.push(...collectEntriesForMap(context.alwaysAllowRules, 'allow'))
  }
  if (allowedBehaviors.has('deny')) {
    out.push(...collectEntriesForMap(context.alwaysDenyRules, 'deny'))
  }
  if (allowedBehaviors.has('ask')) {
    out.push(...collectEntriesForMap(context.alwaysAskRules, 'ask'))
  }
  return out
}

export type PermissionRuleListProps = {
  entries: readonly PermissionRuleEntry[]
  emptyMessage?: string
  showBehaviorBadge?: boolean
  isActive?: boolean
  onDeleteRule?: (entry: PermissionRuleEntry) => void
  onRequestAdd?: () => void
}

export function PermissionRuleList({
  entries,
  emptyMessage = 'No permission rules configured.',
  showBehaviorBadge = false,
  isActive = true,
  onDeleteRule,
  onRequestAdd,
}: PermissionRuleListProps): React.ReactNode {
  const [selectedIndex, setSelectedIndex] = useState(0)

  useEffect(() => {
    setSelectedIndex(prev =>
      entries.length === 0 ? 0 : Math.min(prev, entries.length - 1),
    )
  }, [entries.length])

  useInput(
    (input, key, event) => {
      if (input === 'a' || input === '+') {
        if (onRequestAdd) {
          onRequestAdd()
          event.stopImmediatePropagation()
        }
        return
      }
      if (entries.length === 0) return

      if (key.upArrow || input === 'k') {
        setSelectedIndex(i => Math.max(0, i - 1))
        event.stopImmediatePropagation()
        return
      }
      if (key.downArrow || input === 'j') {
        setSelectedIndex(i => Math.min(entries.length - 1, i + 1))
        event.stopImmediatePropagation()
        return
      }
      if (input === 'd' || key.delete || key.backspace) {
        const target = entries[selectedIndex]
        if (target && onDeleteRule && isRemovableRuleSource(target.source)) {
          onDeleteRule(target)
          event.stopImmediatePropagation()
        }
      }
    },
    { isActive },
  )

  const MAX_VISIBLE = 8
  const startIdx = Math.max(
    0,
    Math.min(
      selectedIndex - Math.floor(MAX_VISIBLE / 2),
      Math.max(0, entries.length - MAX_VISIBLE),
    ),
  )
  const endIdx = Math.min(entries.length, startIdx + MAX_VISIBLE)
  const visibleEntries = entries.slice(startIdx, endIdx)
  const hiddenAbove = startIdx
  const hiddenBelow = Math.max(0, entries.length - endIdx)

  return (
    <Box flexDirection="column" gap={1}>
      {entries.length === 0 ? (
        <ThemedText dimColor>{emptyMessage}</ThemedText>
      ) : (
        <Box flexDirection="column">
          {hiddenAbove > 0 ? (
            <Box paddingLeft={2}>
              <ThemedText dimColor>
                {FIGURES.arrowUp} {hiddenAbove} more above
              </ThemedText>
            </Box>
          ) : null}
          {visibleEntries.map((entry, relIdx) => {
            const idx = startIdx + relIdx
            const focused = isActive && idx === selectedIndex
            const removable = isRemovableRuleSource(entry.source)
            const behaviorColor =
              entry.behavior === 'allow'
                ? 'success'
                : entry.behavior === 'deny'
                  ? 'error'
                  : 'warning'
            return (
              <Box
                key={`${entry.behavior}:${entry.source}:${entry.rawRule}:${idx}`}
                flexDirection="row"
                flexWrap="wrap"
                gap={1}
              >
                <ThemedText color={focused ? 'suggestion' : 'inactive'} bold={focused}>
                  {focused ? '❯' : ' '}
                </ThemedText>
                {showBehaviorBadge ? (
                  <ThemedText color={behaviorColor}>
                    [{entry.behavior}]
                  </ThemedText>
                ) : null}
                <ThemedText
                  bold={focused}
                  color={focused ? 'text' : undefined}
                >
                  {formatRuleExpression({
                    toolName: entry.toolName,
                    ruleContent: entry.ruleContent,
                  })}
                </ThemedText>
                <ThemedText color="suggestion" dimColor={!focused}>
                  {formatRuleSourceBadge(entry.source)}
                </ThemedText>
                {focused ? (
                  removable && onDeleteRule ? (
                    <ThemedText color="error" dimColor>
                      [d: Delete]
                    </ThemedText>
                  ) : (
                    <ThemedText dimColor>(read-only)</ThemedText>
                  )
                ) : null}
              </Box>
            )
          })}
          {hiddenBelow > 0 ? (
            <Box paddingLeft={2}>
              <ThemedText dimColor>
                {FIGURES.arrowDown} {hiddenBelow} more below
              </ThemedText>
            </Box>
          ) : null}
        </Box>
      )}
      <Box flexDirection="row" flexWrap="wrap" gap={2}>
        {onRequestAdd ? (
          <ThemedText color="suggestion" dimColor={!isActive}>
            + Press &apos;a&apos; to add a rule
          </ThemedText>
        ) : null}
        {entries.length > 0 && onDeleteRule ? (
          <ThemedText dimColor>
            Up/Down select · &apos;d&apos; delete rule
          </ThemedText>
        ) : null}
      </Box>
    </Box>
  )
}
