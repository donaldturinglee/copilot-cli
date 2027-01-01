import React, { useMemo, useState } from 'react'
import { useTerminalSize } from '../hooks/use_terminal_size.js'
import { Box } from '../ink/components/box.js'
import { useInput } from '../ink/hooks/use_input.js'
import type { LogOption } from '../types/logs.js'
import { formatRelativeTimeAgo } from '../utilities/format.js'
import { Select } from './custom_select/select.js'
import { ThemedText } from './design_system/themed_text.js'
import { SessionPreview } from './session_preview.js'
import { TextInput } from './text_input.js'

export type LogSelectorProps = {
  logs: readonly LogOption[]
  onSelect: (log: LogOption) => void
  onCancel: () => void
}

export function LogSelector({
  logs,
  onSelect,
  onCancel,
}: LogSelectorProps): React.ReactNode {
  const { rows } = useTerminalSize()
  const [query, setQuery] = useState('')
  const [focusedId, setFocusedId] = useState<string>(
    logs[0]?.sessionId ?? '0',
  )
  const [forcePreview, setForcePreview] = useState(false)

  useInput((input, key, event) => {
    if (key.ctrl && input.toLowerCase() === 'v') {
      setForcePreview(prev => !prev)
      event.stopImmediatePropagation()
    }
  })

  const showPreview = rows >= 24 || forcePreview
  const visibleOptionCount = Math.max(
    2,
    Math.min(8, Math.floor((rows - (showPreview ? 14 : 8)) / 2)),
  )

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return logs
    return logs.filter(log => {
      const hay = [
        log.customTitle,
        log.summary,
        log.firstPrompt,
        log.gitBranch,
        log.tag,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
      return hay.includes(q)
    })
  }, [logs, query])

  if (logs.length === 0) {
    return <ThemedText dimColor>No saved sessions found.</ThemedText>
  }

  const focused =
    filtered.find((l, idx) => (l.sessionId ?? String(idx)) === focusedId) ??
    filtered[0] ??
    null

  return (
    <Box flexDirection="column" gap={1}>
      <Box flexDirection="row" gap={1}>
        <ThemedText color="suggestion" bold>
          Search:
        </ThemedText>
        <TextInput
          value={query}
          onChange={next => {
            setQuery(next)
          }}
          onSubmit={() => {
            if (focused) onSelect(focused)
          }}
          placeholder="Filter sessions by title, prompt, branch, or #tag…"
        />
      </Box>
      {filtered.length === 0 ? (
        <ThemedText dimColor>
          No sessions matching &quot;{query}&quot;.
        </ThemedText>
      ) : (
        <>
          <Select
            hideIndexes={true}
            visibleOptionCount={visibleOptionCount}
            options={filtered.map((log, idx) => {
              const modifiedMs =
                log.modified instanceof Date
                  ? log.modified.getTime()
                  : typeof log.modified === 'number'
                    ? log.modified
                    : undefined
              const metaParts = [`${log.messageCount} msgs`]
              if (log.gitBranch) metaParts.push(log.gitBranch)
              if (log.tag) metaParts.push(`#${log.tag}`)
              if (modifiedMs) {
                metaParts.push(formatRelativeTimeAgo(new Date(modifiedMs)))
              }
              return {
                label:
                  log.customTitle ??
                  log.summary ??
                  log.firstPrompt.slice(0, 64) ??
                  `Session ${idx + 1}`,
                value: log.sessionId ?? String(idx),
                description: metaParts.join(' · '),
              }
            })}
            onFocus={setFocusedId}
            onChange={val => {
              const hit = filtered.find(
                (l, idx) => (l.sessionId ?? String(idx)) === val,
              )
              if (hit) onSelect(hit)
            }}
            onCancel={onCancel}
          />
          {showPreview ? <SessionPreview session={focused} /> : null}
        </>
      )}
    </Box>
  )
}
