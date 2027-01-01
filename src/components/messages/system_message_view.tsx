import React, { memo } from 'react'
import { BLACK_CIRCLE, TEARDROP_ASTERISK } from '../../constants/figures.js'
import { Box } from '../../ink/components/box.js'
import { NoSelect } from '../../ink/components/no_select.js'
import type { SystemMessage } from '../../types/message.js'
import { getGlobalConfig } from '../../utilities/config.js'
import { CompactSummary } from '../compact_summary.js'
import { ThemedText } from '../design_system/themed_text.js'
import { FilePathLink } from '../file_path_link.js'
import { MessageResponse } from '../message_response.js'

export type SystemMessageViewProps = {
  message: SystemMessage
  width?: number
  verbose?: boolean
}

export const SystemMessageView = memo(function SystemMessageView({
  message,
  width = 80,
  verbose = false,
}: SystemMessageViewProps): React.ReactNode {
  if (message.isMeta && !verbose) return null

  switch (message.subtype) {
    case 'compact_boundary':
      return (
        <CompactSummary
          messagesSummarized={message.compactMetadata.messagesSummarized}
          preTokens={message.compactMetadata.preTokens}
          summaryText={verbose ? message.content : undefined}
          width={Math.min(width, 72)}
        />
      )

    case 'microcompact_boundary':
      return (
        <Box marginLeft={2}>
          <ThemedText dimColor>
            Microcompacted · saved{' '}
            {message.microcompactMetadata.tokensSaved.toLocaleString()} tokens
          </ThemedText>
        </Box>
      )

    case 'api_error': {
      const isFinalAttempt = message.retryAttempt >= message.maxRetries
      if (!verbose && !isFinalAttempt && message.retryAttempt < 4) {
        return null
      }
      return (
        <Box marginLeft={2}>
          <ThemedText color={isFinalAttempt ? 'error' : 'warning'}>
            API error ({message.retryAttempt}/{message.maxRetries}):{' '}
            {message.error.message}
            {!isFinalAttempt && message.retryInMs > 0
              ? ` · retrying in ${Math.max(1, Math.round(message.retryInMs / 1000))}s…`
              : ''}
          </ThemedText>
        </Box>
      )
    }

    case 'stop_hook_summary':
      if (!verbose && !message.hasOutput && message.hookErrors.length === 0) {
        return null
      }
      return (
        <Box flexDirection="column" marginTop={1}>
          <Box flexDirection="row">
            <NoSelect fromLeftEdge minWidth={2} flexShrink={0}>
              <ThemedText
                color={message.hookErrors.length > 0 ? 'error' : 'subtle'}
              >
                {BLACK_CIRCLE}{' '}
              </ThemedText>
            </NoSelect>
            <ThemedText dimColor={message.hookErrors.length === 0}>
              Ran {message.hookCount} stop hook
              {message.hookCount === 1 ? '' : 's'}
            </ThemedText>
          </Box>
          {message.hookErrors.length > 0 ? (
            <MessageResponse>
              <ThemedText color="error">
                {message.hookErrors.join('; ')}
              </ThemedText>
            </MessageResponse>
          ) : null}
        </Box>
      )

    case 'turn_duration': {
      const showDuration =
        verbose || (getGlobalConfig().showTurnDuration ?? true)
      if (!showDuration) return null
      const secs = Math.max(1, Math.round(message.durationMs / 1000))
      const formatted =
        secs >= 60 ? `${Math.floor(secs / 60)}m ${secs % 60}s` : `${secs}s`
      return (
        <Box flexDirection="row" marginTop={1}>
          <NoSelect fromLeftEdge minWidth={2} flexShrink={0}>
            <ThemedText dimColor>{TEARDROP_ASTERISK} </ThemedText>
          </NoSelect>
          <ThemedText dimColor>Worked for {formatted}</ThemedText>
        </Box>
      )
    }

    case 'memory_saved':
      return (
        <Box marginLeft={2} flexDirection="row" flexWrap="wrap">
          <ThemedText dimColor>{message.verb ?? 'Saved'} memory (</ThemedText>
          {message.writtenPaths.map((p, idx) => (
            <React.Fragment key={p}>
              {idx > 0 ? <ThemedText dimColor>, </ThemedText> : null}
              <FilePathLink filePath={p} />
            </React.Fragment>
          ))}
          <ThemedText dimColor>)</ThemedText>
        </Box>
      )

    case 'agents_killed':
      return (
        <Box flexDirection="row" marginTop={1}>
          <NoSelect fromLeftEdge minWidth={2} flexShrink={0}>
            <ThemedText color="error">{BLACK_CIRCLE} </ThemedText>
          </NoSelect>
          <ThemedText dimColor>All background agents stopped</ThemedText>
        </Box>
      )

    case 'local_command':
    case 'informational': {
      const color =
        message.level === 'warning'
          ? 'warning'
          : message.level === 'suggestion'
            ? 'suggestion'
            : 'subtle'
      return (
        <Box marginLeft={2}>
          <ThemedText color={color}>{message.content}</ThemedText>
        </Box>
      )
    }

    case 'away_summary':
    case 'bridge_status':
    case 'scheduled_task_fire':
    case 'permission_retry':
    case 'file_snapshot':
    case 'thinking':
      return (
        <Box marginLeft={2}>
          <ThemedText dimColor>{message.content}</ThemedText>
        </Box>
      )

    case 'api_metrics':
      if (!verbose) return null
      return (
        <Box marginLeft={2}>
          <ThemedText dimColor>
            TTFT {message.ttftMs}ms · {message.otps.toFixed(1)} tok/s
          </ThemedText>
        </Box>
      )
  }
})
