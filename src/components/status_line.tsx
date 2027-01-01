import { execFile } from 'child_process'
import React, { useEffect, useRef, useState } from 'react'
import { getSessionId } from '../bootstrap/state.js'
import { getMacroVersion } from '../constants/version.js'
import { getTotalCost } from '../cost_tracker.js'
import { Ansi } from '../ink/components/ansi.js'
import { Box } from '../ink/components/box.js'
import { Text } from '../ink/components/text.js'
import { useOptionalAppState } from '../state/app_state.js'
import type { EffortValue } from '../types/forward.js'
import type { PermissionMode } from '../types/permissions.js'
import { isFullscreenEnvEnabled } from '../utilities/fullscreen.js'
import { shouldSkipHookDueToTrust } from '../utilities/hooks.js'
import { Byline } from './design_system/byline.js'
import { ThemedText } from './design_system/themed_text.js'
import { EffortIndicator } from './effort_indicator.js'
import { FastIcon } from './fast_icon.js'

export const STATUSLINE_DEBOUNCE_MS = 300

export type StatusLinePayload = {
  cwd: string
  model: { id: string; display_name: string }
  model_id?: string
  modelInfo?: { id: string; display_name: string }
  version?: string
  session_id?: string
  transcript_path?: string
  permissionMode: PermissionMode
  permission_mode?: PermissionMode
  costUsd: number
  contextPercent?: number
  exceeds_200k_tokens?: boolean
  output_style?: { name: string }
  vim?: { mode: 'INSERT' | 'NORMAL' }
  workspace?: { current_dir: string; project_dir: string; added_dirs?: string[] }
  cost?: { total_cost_usd: number }
  context_window?: {
    used_percentage: number
    remaining_percentage: number
  }
}

export type StatusLineProps = {
  cwd: string
  model: string
  permissionMode: PermissionMode
  effort?: EffortValue
  fastMode?: boolean
  vimMode?: 'INSERT' | 'NORMAL' | null
  contextPercent?: number
  statusLineCommand?: string
  overrideText?: string
  queuedCount?: number
  /** Injectable command runner for tests. */
  commandRunner?: (
    command: string,
    payload: StatusLinePayload,
  ) => Promise<string>
}

function defaultRunStatusCommand(
  command: string,
  payload: StatusLinePayload,
): Promise<string> {
  return new Promise(resolve => {
    const shell = process.platform === 'win32' ? 'cmd.exe' : '/bin/sh'
    const args =
      process.platform === 'win32' ? ['/c', command] : ['-c', command]
    const child = execFile(
      shell,
      args,
      {
        cwd: payload.cwd,
        timeout: 1500,
        maxBuffer: 16 * 1024,
      },
      (err, stdout) => {
        if (err) {
          resolve('')
          return
        }
        resolve(stdout.trim().split('\n')[0] ?? '')
      },
    )
    if (child.stdin) {
      child.stdin.end(JSON.stringify(payload))
    }
  })
}

/**
 * User-configurable custom status line (`settings.statusLine.command`) with
 * 300ms debounced subprocess execution, matching `v1` `StatusLine`.
 */
export function StatusLine({
  cwd,
  model,
  permissionMode,
  effort,
  fastMode = false,
  vimMode = null,
  contextPercent,
  statusLineCommand,
  overrideText,
  queuedCount = 0,
  commandRunner = defaultRunStatusCommand,
}: StatusLineProps): React.ReactNode {
  const [externalText, setExternalText] = useState<string>('')
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const costUsd = getTotalCost()
  const hooksDisabled =
    useOptionalAppState(s => s.settings.disableAllHooks === true) ?? false
  const statusLinePadding =
    useOptionalAppState(
      s =>
        (s.settings as { statusLine?: { padding?: number } }).statusLine
          ?.padding,
    ) ?? 0

  useEffect(() => {
    if (!statusLineCommand || hooksDisabled || shouldSkipHookDueToTrust()) {
      setExternalText('')
      return
    }
    if (timerRef.current) clearTimeout(timerRef.current)
    let cancelled = false
    const usedPct = contextPercent ?? 0
    timerRef.current = setTimeout(() => {
      void commandRunner(statusLineCommand, {
        cwd,
        model: { id: model, display_name: model },
        model_id: model,
        modelInfo: { id: model, display_name: model },
        version: getMacroVersion(),
        session_id: getSessionId(),
        transcript_path: '',
        permissionMode,
        permission_mode: permissionMode,
        costUsd,
        contextPercent,
        exceeds_200k_tokens: false,
        output_style: { name: 'default' },
        ...(vimMode ? { vim: { mode: vimMode } } : {}),
        workspace: { current_dir: cwd, project_dir: cwd, added_dirs: [] },
        cost: { total_cost_usd: costUsd },
        context_window: {
          used_percentage: usedPct,
          remaining_percentage: Math.max(0, 100 - usedPct),
        },
      }).then(text => {
        if (!cancelled) setExternalText(text)
      })
    }, STATUSLINE_DEBOUNCE_MS)
    if (typeof timerRef.current.unref === 'function') {
      timerRef.current.unref()
    }
    return () => {
      cancelled = true
      if (timerRef.current) {
        clearTimeout(timerRef.current)
        timerRef.current = null
      }
    }
  }, [
    statusLineCommand,
    hooksDisabled,
    cwd,
    model,
    permissionMode,
    costUsd,
    contextPercent,
    commandRunner,
  ])

  const customLine = overrideText || externalText
  if (customLine) {
    return (
      <Box
        flexDirection="row"
        height={1}
        overflow="hidden"
        paddingX={statusLinePadding}
      >
        <Ansi dimColor>{customLine}</Ansi>
      </Box>
    )
  }

  if (statusLineCommand) {
    return isFullscreenEnvEnabled() ? <Text> </Text> : null
  }

  return (
    <Box flexDirection="row" justifyContent="space-between">
      <Byline>
        {vimMode ? <ThemedText dimColor>-- {vimMode} --</ThemedText> : null}
        <ThemedText dimColor>{model}</ThemedText>
        {effort ? <EffortIndicator effort={effort} /> : null}
        {fastMode ? <FastIcon active /> : null}
        {queuedCount > 0 ? (
          <ThemedText color="warning">{queuedCount} queued</ThemedText>
        ) : null}
      </Byline>
      <Byline>
        {contextPercent !== undefined ? (
          <ThemedText
            color={contextPercent >= 85 ? 'warning' : 'inactive'}
            dimColor={contextPercent < 85}
          >
            ctx {Math.round(contextPercent)}%
          </ThemedText>
        ) : null}
        {costUsd > 0 ? (
          <ThemedText dimColor>${costUsd.toFixed(4)}</ThemedText>
        ) : null}
      </Byline>
    </Box>
  )
}
