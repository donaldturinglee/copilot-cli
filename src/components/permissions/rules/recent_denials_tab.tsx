import React, { useEffect, useMemo, useState } from 'react'
import { FIGURES } from '../../../constants/figures.js'
import { Box } from '../../../ink/components/box.js'
import { useInput } from '../../../ink/hooks/use_input.js'
import { useOptionalAppState } from '../../../state/app_state.js'
import type {
  PermissionRuleValue,
  PermissionUpdate,
} from '../../../types/permissions.js'
import {
  type AutoModeDenialRecord,
  getAutoModeDenials,
  subscribeAutoModeDenials,
} from '../../../utilities/auto_mode_denials.js'
import { ThemedText } from '../../design_system/themed_text.js'
import type { EditableRuleDestination } from './add_permission_rule.js'
import {
  formatRuleExpression,
  parseRuleExpression,
} from './permission_rule_list.js'

export type RecentDenialItem = {
  id?: string
  toolName: string
  ruleContent?: string
  display?: string
  reason?: string
  timestamp?: number
}

/**
 * Converts a denied tool invocation record into a concrete `PermissionRuleValue`
 * suitable for one-step promotion to an Allow rule.
 */
export function denialToAllowRule(
  item: RecentDenialItem,
): PermissionRuleValue {
  if (item.ruleContent !== undefined && item.ruleContent.trim() !== '') {
    return {
      toolName: item.toolName,
      ruleContent: item.ruleContent.trim(),
    }
  }
  const display = item.display?.trim()
  if (display) {
    if (display.includes('(') && display.endsWith(')')) {
      return parseRuleExpression(display)
    }
    if (item.toolName === 'Bash' || item.toolName === 'PowerShell') {
      return {
        toolName: item.toolName,
        ruleContent: display,
      }
    }
  }
  return { toolName: item.toolName }
}

export type RecentDenialsTabProps = {
  denials?: readonly RecentDenialItem[]
  defaultDestination?: EditableRuleDestination
  isActive?: boolean
  onPromoteToAllow: (update: PermissionUpdate, item: RecentDenialItem) => void
}

export function RecentDenialsTab({
  denials: propDenials,
  defaultDestination = 'localSettings',
  isActive = true,
  onPromoteToAllow,
}: RecentDenialsTabProps): React.ReactNode {
  const [liveAutoDenials, setLiveAutoDenials] = useState<
    readonly AutoModeDenialRecord[]
  >(() => [...getAutoModeDenials()])
  const speculationBoundary = useOptionalAppState(s =>
    s.speculation.status === 'active' ? s.speculation.boundary : null,
  )

  useEffect(() => {
    if (propDenials !== undefined) return
    setLiveAutoDenials([...getAutoModeDenials()])
    return subscribeAutoModeDenials(() => {
      setLiveAutoDenials([...getAutoModeDenials()])
    })
  }, [propDenials])

  const items: readonly RecentDenialItem[] = useMemo(() => {
    if (propDenials !== undefined) {
      return propDenials
    }
    const merged: RecentDenialItem[] = liveAutoDenials.map((rec, idx) => ({
      id: `auto-${rec.timestamp}-${idx}`,
      toolName: rec.toolName,
      display: rec.display,
      reason: rec.reason,
      timestamp: rec.timestamp,
    }))
    if (speculationBoundary && speculationBoundary.type === 'denied_tool') {
      merged.push({
        id: `spec-${speculationBoundary.completedAt}`,
        toolName: speculationBoundary.toolName,
        display: speculationBoundary.detail,
        reason: 'Speculation boundary denied tool call',
        timestamp: speculationBoundary.completedAt,
      })
    }
    return merged
  }, [liveAutoDenials, propDenials, speculationBoundary])

  const [selectedIndex, setSelectedIndex] = useState(0)
  const [promotedKeys, setPromotedKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  )

  useEffect(() => {
    setSelectedIndex(prev =>
      items.length === 0 ? 0 : Math.min(prev, items.length - 1),
    )
  }, [items.length])

  useInput(
    (input, key, event) => {
      if (items.length === 0) return

      if (key.upArrow || input === 'k') {
        setSelectedIndex(i => Math.max(0, i - 1))
        event.stopImmediatePropagation()
        return
      }
      if (key.downArrow || input === 'j') {
        setSelectedIndex(i => Math.min(items.length - 1, i + 1))
        event.stopImmediatePropagation()
        return
      }
      if (key.return || input === 'a' || input === 'p') {
        const item = items[selectedIndex]
        if (!item) return
        const itemKey = item.id ?? `${item.toolName}:${item.display ?? ''}:${selectedIndex}`
        const rule = denialToAllowRule(item)
        onPromoteToAllow(
          {
            type: 'addRules',
            behavior: 'allow',
            destination: defaultDestination,
            rules: [rule],
          },
          item,
        )
        setPromotedKeys(prev => {
          const next = new Set(prev)
          next.add(itemKey)
          return next
        })
        event.stopImmediatePropagation()
      }
    },
    { isActive },
  )

  const MAX_VISIBLE = 6
  const startIdx = Math.max(
    0,
    Math.min(
      selectedIndex - Math.floor(MAX_VISIBLE / 2),
      Math.max(0, items.length - MAX_VISIBLE),
    ),
  )
  const endIdx = Math.min(items.length, startIdx + MAX_VISIBLE)
  const visibleItems = items.slice(startIdx, endIdx)
  const hiddenAbove = startIdx
  const hiddenBelow = Math.max(0, items.length - endIdx)

  return (
    <Box flexDirection="column" gap={1}>
      {items.length === 0 ? (
        <ThemedText dimColor>
          No denied tool calls recorded in this session.
        </ThemedText>
      ) : (
        <Box flexDirection="column">
          {hiddenAbove > 0 ? (
            <Box paddingLeft={2}>
              <ThemedText dimColor>
                {FIGURES.arrowUp} {hiddenAbove} more above
              </ThemedText>
            </Box>
          ) : null}
          {visibleItems.map((item, relIdx) => {
            const idx = startIdx + relIdx
            const focused = isActive && idx === selectedIndex
            const itemKey =
              item.id ?? `${item.toolName}:${item.display ?? ''}:${idx}`
            const promoted = promotedKeys.has(itemKey)
            const candidateExpr = formatRuleExpression(denialToAllowRule(item))
            return (
              <Box key={itemKey} flexDirection="column">
                <Box flexDirection="row" flexWrap="wrap" gap={1}>
                  <ThemedText
                    bold={focused}
                    color={focused ? 'suggestion' : 'inactive'}
                  >
                    {focused ? '❯' : ' '}
                  </ThemedText>
                  <ThemedText bold={focused} color={promoted ? 'success' : 'error'}>
                    {candidateExpr}
                  </ThemedText>
                  {promoted ? (
                    <ThemedText color="success">[Allowed]</ThemedText>
                  ) : focused ? (
                    <ThemedText color="suggestion">
                      [Enter: Promote to Allow]
                    </ThemedText>
                  ) : null}
                </Box>
                {item.reason ? (
                  <Box marginLeft={2}>
                    <ThemedText dimColor>Reason: {item.reason}</ThemedText>
                  </Box>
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
      {items.length > 0 ? (
        <ThemedText dimColor>
          Up/Down select · Enter or &apos;a&apos; promote to Allow ({defaultDestination})
        </ThemedText>
      ) : null}
    </Box>
  )
}
