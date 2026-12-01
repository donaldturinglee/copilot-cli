import React, { useEffect, useMemo, useState } from 'react'
import { useTerminalSize } from '../hooks/use_terminal_size.js'
import { Box } from '../ink/components/box.js'
import { Text } from '../ink/components/text.js'
import type { LocalJsxCommandOnDone } from '../types/command.js'
import { Select, type SelectOptionItem } from './custom_select/index.js'
import { Byline } from './design_system/byline.js'
import { Dialog } from './design_system/dialog.js'
import { KeyboardShortcutHint } from './design_system/keyboard_shortcut_hint.js'
import { ThemedText } from './design_system/themed_text.js'

export type CodeSession = {
  id: string
  title: string
  status: 'running' | 'completed' | 'failed' | 'idle' | string
  updatedAt?: string
  repoName?: string
  branch?: string
}

export type ResumeTaskProps = {
  onDone: LocalJsxCommandOnDone
  fetchSessions?: () => Promise<CodeSession[]>
  detectRepo?: () => Promise<string | null>
  onResumeSession?: (session: CodeSession) => Promise<void> | void
}

export function ResumeTask({
  onDone,
  fetchSessions,
  detectRepo,
  onResumeSession,
}: ResumeTaskProps): React.ReactNode {
  const { columns } = useTerminalSize()
  const [loading, setLoading] = useState<boolean>(Boolean(fetchSessions))
  const [error, setError] = useState<string | null>(null)
  const [sessions, setSessions] = useState<CodeSession[]>([])
  const [currentRepo, setCurrentRepo] = useState<string | null>(null)

  useEffect(() => {
    if (!fetchSessions) {
      setLoading(false)
      return
    }
    let cancelled = false
    setLoading(true)
    void Promise.all([
      fetchSessions(),
      detectRepo ? detectRepo() : Promise.resolve(null),
    ])
      .then(([loadedSessions, repo]) => {
        if (cancelled) {
          return
        }
        setSessions(loadedSessions)
        setCurrentRepo(repo)
        setLoading(false)
      })
      .catch((err: unknown) => {
        if (cancelled) {
          return
        }
        setError(err instanceof Error ? err.message : String(err))
        setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [fetchSessions, detectRepo])

  const filteredSessions = useMemo(() => {
    if (!currentRepo) {
      return sessions
    }
    return sessions.filter(
      session => !session.repoName || session.repoName === currentRepo,
    )
  }, [sessions, currentRepo])

  const options = useMemo<SelectOptionItem<string>[]>(
    () =>
      filteredSessions.map(session => {
        const metaParts = [session.status]
        if (session.branch) {
          metaParts.push(session.branch)
        }
        if (session.updatedAt) {
          metaParts.push(session.updatedAt)
        }
        return {
          value: session.id,
          label: session.title || session.id,
          description: metaParts.join(' · '),
        }
      }),
    [filteredSessions],
  )

  const handleCancel = (): void => {
    onDone('Resume task cancelled', { display: 'skip' })
  }

  const handleSelect = (sessionId: string): void => {
    const target = filteredSessions.find(s => s.id === sessionId)
    if (!target) {
      handleCancel()
      return
    }
    if (onResumeSession) {
      void Promise.resolve(onResumeSession(target)).finally(() => {
        onDone(`Resumed session ${target.id}`, { display: 'skip' })
      })
      return
    }
    onDone(`Selected session ${target.id}`, { display: 'system' })
  }

  return (
    <Dialog
      title="Resume cloud task"
      subtitle={currentRepo ? `Repository: ${currentRepo}` : undefined}
      borderColor="background"
      onCancel={handleCancel}
      width={Math.min(Math.max(48, columns - 4), 100)}
      footer={
        <Byline>
          {options.length > 0 ? (
            <KeyboardShortcutHint shortcut="↑/↓" action="select" />
          ) : null}
          {options.length > 0 ? (
            <KeyboardShortcutHint shortcut="Enter" action="resume" />
          ) : null}
          <KeyboardShortcutHint shortcut="Esc" action="cancel" />
        </Byline>
      }
    >
      <Box flexDirection="column" gap={1}>
        {loading ? (
          <ThemedText dimColor>Loading remote sessions…</ThemedText>
        ) : error ? (
          <ThemedText color="error">{error}</ThemedText>
        ) : options.length === 0 ? (
          <ThemedText dimColor>No remote sessions found</ThemedText>
        ) : (
          <Select
            options={options}
            onChange={handleSelect}
            onCancel={handleCancel}
          />
        )}
      </Box>
    </Dialog>
  )
}
