import React, { memo } from 'react'
import { useTerminalSize } from '../../hooks/use_terminal_size.js'
import { Box } from '../../ink/components/box.js'
import { useAppState } from '../../state/app_state.js'
import type { PermissionMode } from '../../types/permissions.js'
import type { VimMode } from '../../vim/types.js'
import { ThemedText } from '../design_system/themed_text.js'
import { StatusLine } from '../status_line.js'
import { TokenWarning } from '../token_warning.js'
import { PromptInputFooterLeftSide } from './prompt_input_footer_left_side.js'
import {
  type FooterSuggestionItem,
  PromptInputFooterSuggestions,
} from './prompt_input_footer_suggestions.js'
import { PromptInputHelpMenu } from './prompt_input_help_menu.js'
import type { PromptInputVisualMode } from './prompt_input_mode_indicator.js'

export type PromptInputFooterProps = {
  cwd: string
  model: string
  mode: PromptInputVisualMode
  permissionMode: PermissionMode
  vimEnabled?: boolean
  vimMode?: VimMode
  helpOpen: boolean
  suppressHint: boolean
  isLoading: boolean
  isPasting?: boolean
  exitMessage?: { show: boolean; key?: string }
  suggestions: readonly FooterSuggestionItem[]
  selectedSuggestion: number
  statusLineCommand?: string
  usedTokens?: number
  contextWindow?: number
  fullscreen?: boolean
}

export const PromptInputFooter = memo(function PromptInputFooter({
  cwd,
  model,
  mode,
  permissionMode,
  vimEnabled = false,
  vimMode,
  helpOpen,
  suppressHint: suppressHintFromProps,
  isLoading,
  isPasting = false,
  exitMessage,
  suggestions,
  selectedSuggestion,
  statusLineCommand,
  usedTokens = 0,
  contextWindow = 200_000,
  fullscreen = false,
}: PromptInputFooterProps): React.ReactNode {
  const { columns, rows } = useTerminalSize()
  const activeNotif = useAppState(s => s.notifications.current)
  const verbose = useAppState(s => s.verbose)
  const mcpClients = useAppState(s => s.mcp.clients)

  const isNarrow = columns < 80
  const isShort = fullscreen && rows < 24
  const hasCustomStatusLine = Boolean(statusLineCommand)
  const suppressHint = suppressHintFromProps || hasCustomStatusLine

  if (suggestions.length > 0) {
    return (
      <Box paddingX={2} paddingY={0}>
        <PromptInputFooterSuggestions
          suggestions={suggestions}
          selectedSuggestion={selectedSuggestion}
        />
      </Box>
    )
  }

  if (helpOpen) {
    return (
      <PromptInputHelpMenu dimColor={true} fixedWidth={true} paddingX={2} />
    )
  }

  const failedMcpCount = mcpClients.filter(c => c.type === 'failed').length

  return (
    <Box
      flexDirection={isNarrow ? 'column' : 'row'}
      justifyContent={isNarrow ? 'flex-start' : 'space-between'}
      paddingX={2}
      gap={isNarrow ? 0 : 1}
    >
      <Box flexDirection="column" flexShrink={isNarrow ? 0 : 1}>
        {mode === 'prompt' &&
        !isShort &&
        !exitMessage?.show &&
        !isPasting &&
        hasCustomStatusLine ? (
          <StatusLine
            cwd={cwd}
            model={model}
            permissionMode={permissionMode}
            vimMode={vimEnabled ? (vimMode ?? 'INSERT') : null}
            statusLineCommand={statusLineCommand}
          />
        ) : null}
        <PromptInputFooterLeftSide
          exitMessage={exitMessage}
          vimEnabled={vimEnabled}
          vimMode={vimMode}
          mode={mode}
          permissionMode={permissionMode}
          suppressHint={suppressHint}
          isLoading={isLoading}
          isPasting={isPasting}
        />
      </Box>

      <Box flexShrink={1} gap={1} flexDirection="row" alignItems="center">
        {activeNotif && 'jsx' in activeNotif && activeNotif.jsx ? (
          (activeNotif.jsx as React.ReactNode)
        ) : activeNotif &&
          'text' in activeNotif &&
          typeof activeNotif.text === 'string' ? (
          <ThemedText
            color={
              (activeNotif.color as 'warning' | 'error' | 'suggestion') ??
              'warning'
            }
            wrap="truncate-end"
          >
            {activeNotif.text}
          </ThemedText>
        ) : failedMcpCount > 0 ? (
          <ThemedText color="error">
            {failedMcpCount} MCP server{failedMcpCount === 1 ? '' : 's'} failed
            · /mcp
          </ThemedText>
        ) : contextWindow > 0 && usedTokens / contextWindow >= 0.75 ? (
          <TokenWarning usedTokens={usedTokens} contextWindow={contextWindow} />
        ) : verbose ? (
          <ThemedText dimColor>
            Showing detailed transcript · ctrl+o to toggle
          </ThemedText>
        ) : (
          <TokenWarning usedTokens={usedTokens} contextWindow={contextWindow} />
        )}
      </Box>
    </Box>
  )
})
