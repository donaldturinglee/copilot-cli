import React, { useMemo, useState } from 'react'
import { FIGURES } from '../../constants/figures.js'
import { Box } from '../../ink/components/box.js'
import { useInput } from '../../ink/hooks/use_input.js'
import { useAppState } from '../../state/app_state.js'
import { getHooksConfigFromSnapshot } from '../../utilities/hooks/hooks_config_snapshot.js'
import { Dialog } from '../design_system/dialog.js'
import { ThemedText } from '../design_system/themed_text.js'

export type HooksDialogProps = {
  onClose: () => void
}

type HookDetailRow = {
  key: string
  event: string
  matcher: string
  summary: string
}

const MAX_VISIBLE_ROWS = 10

export function HooksDialog({ onClose }: HooksDialogProps): React.ReactNode {
  const settings = useAppState(s => s.settings)
  const disableAllHooks = Boolean(settings.disableAllHooks)
  const snapshot = getHooksConfigFromSnapshot() ?? settings.hooks ?? {}

  const rows = useMemo<HookDetailRow[]>(() => {
    const out: HookDetailRow[] = []
    for (const [event, matchers] of Object.entries(snapshot)) {
      if (!Array.isArray(matchers) || matchers.length === 0) continue
      matchers.forEach((m, mIdx) => {
        const matcherObj =
          m && typeof m === 'object' ? (m as Record<string, unknown>) : {}
        const pattern =
          typeof matcherObj.matcher === 'string' && matcherObj.matcher.trim()
            ? matcherObj.matcher.trim()
            : '*'
        const innerHooks = Array.isArray(matcherObj.hooks)
          ? (matcherObj.hooks as Array<Record<string, unknown>>)
          : []
        if (innerHooks.length === 0) {
          out.push({
            key: `${event}:${mIdx}`,
            event,
            matcher: pattern,
            summary: '(no actions)',
          })
          return
        }
        innerHooks.forEach((h, hIdx) => {
          const hType = typeof h.type === 'string' ? h.type : 'command'
          const target =
            typeof h.command === 'string'
              ? h.command
              : typeof h.prompt === 'string'
                ? `prompt: ${h.prompt}`
                : typeof h.url === 'string'
                  ? `http: ${h.url}`
                  : hType
          out.push({
            key: `${event}:${mIdx}:${hIdx}`,
            event,
            matcher: pattern,
            summary: target,
          })
        })
      })
    }
    return out
  }, [snapshot])

  const [selectedIdx, setSelectedIdx] = useState(0)
  const [inspectingRow, setInspectingRow] = useState<HookDetailRow | null>(null)
  const safeSelected =
    rows.length === 0 ? 0 : Math.min(selectedIdx, rows.length - 1)
  const windowStart = Math.max(
    0,
    Math.min(
      safeSelected - Math.floor(MAX_VISIBLE_ROWS / 2),
      Math.max(0, rows.length - MAX_VISIBLE_ROWS),
    ),
  )

  useInput(
    (input, key, event) => {
      if (inspectingRow) {
        if (key.escape || key.return) {
          setInspectingRow(null)
          event.stopImmediatePropagation()
        }
        return
      }
      if (rows.length === 0) return
      if (key.upArrow || input === 'k') {
        setSelectedIdx(prev => Math.max(0, prev - 1))
        event.stopImmediatePropagation()
      } else if (key.downArrow || input === 'j') {
        setSelectedIdx(prev => Math.min(rows.length - 1, prev + 1))
        event.stopImmediatePropagation()
      } else if (key.return) {
        const picked = rows[safeSelected]
        if (picked) {
          setInspectingRow(picked)
          event.stopImmediatePropagation()
        }
      }
    },
    { isActive: rows.length > 0 || inspectingRow !== null },
  )

  const visibleRows = rows.slice(windowStart, windowStart + MAX_VISIBLE_ROWS)
  const hiddenAbove = windowStart
  const hiddenBelow = Math.max(0, rows.length - (windowStart + visibleRows.length))

  return (
    <Dialog
      title="Configured Lifecycle Hooks (/hooks)"
      subtitle={
        inspectingRow
          ? `${inspectingRow.event} [${inspectingRow.matcher}]`
          : rows.length > 0
            ? `${rows.length} configured hook(s)`
            : undefined
      }
      overlayId="hooks-dialog"
      dismissOnEnter={rows.length === 0 && !inspectingRow}
      onCancel={() => {
        if (inspectingRow) {
          setInspectingRow(null)
        } else {
          onClose()
        }
      }}
    >
      <Box flexDirection="column" gap={1}>
        {disableAllHooks ? (
          <ThemedText color="warning">
            {FIGURES.warning} All hooks are currently disabled
            (settings.disableAllHooks = true)
          </ThemedText>
        ) : null}
        {inspectingRow ? (
          <Box flexDirection="column">
            <ThemedText bold color="suggestion">
              Event: {inspectingRow.event}
            </ThemedText>
            <ThemedText color="warning">
              Matcher: {inspectingRow.matcher}
            </ThemedText>
            <ThemedText>{inspectingRow.summary}</ThemedText>
          </Box>
        ) : rows.length === 0 ? (
          <ThemedText dimColor>
            No lifecycle hooks configured in settings.json.
          </ThemedText>
        ) : (
          <Box flexDirection="column" gap={0}>
            {hiddenAbove > 0 ? (
              <ThemedText dimColor>
                {FIGURES.arrowUp} {hiddenAbove} more above
              </ThemedText>
            ) : null}
            {visibleRows.map((row, idx) => {
              const actualIdx = windowStart + idx
              const focused = actualIdx === safeSelected
              return (
                <Box key={row.key} flexDirection="row" flexWrap="wrap" gap={1}>
                  <ThemedText color={focused ? 'claude' : 'inactive'}>
                    {focused ? '❯' : ' '}
                  </ThemedText>
                  <ThemedText color="suggestion" bold={focused}>
                    {row.event}
                  </ThemedText>
                  <ThemedText color="warning">[{row.matcher}]</ThemedText>
                  <ThemedText dimColor={!focused} wrap="truncate-end">
                    {row.summary}
                  </ThemedText>
                </Box>
              )
            })}
            {hiddenBelow > 0 ? (
              <ThemedText dimColor>
                {FIGURES.arrowDown} {hiddenBelow} more below
              </ThemedText>
            ) : null}
          </Box>
        )}
      </Box>
    </Dialog>
  )
}
