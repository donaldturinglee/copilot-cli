import React, { memo } from 'react'
import { FIGURES } from '../../constants/figures.js'
import { Box } from '../../ink/components/box.js'
import { NoSelect } from '../../ink/components/no_select.js'
import { CtrlOToExpand } from '../ctrl_o_to_expand.js'
import { ThemedText } from '../design_system/themed_text.js'
import { Markdown } from '../markdown.js'
import { MessageResponse } from '../message_response.js'
import { ToolUseLoader } from '../tool_use_loader.js'

export type AdvisorMessageViewProps = {
  model: string
  advice: string
  question?: string
  width?: number
  isLoading?: boolean
  collapsed?: boolean
  verbose?: boolean
}

export const AdvisorMessageView = memo(function AdvisorMessageView({
  model,
  advice,
  question,
  width,
  isLoading = false,
  collapsed = false,
  verbose = false,
}: AdvisorMessageViewProps): React.ReactNode {
  if (isLoading) {
    return (
      <Box flexDirection="row" width={width}>
        <ToolUseLoader shouldAnimate={true} isUnresolved={true} />
        <ThemedText bold color="suggestion">
          Advising
        </ThemedText>
        <ThemedText dimColor> ({model})…</ThemedText>
      </Box>
    )
  }

  if (collapsed && !verbose) {
    return (
      <Box flexDirection="row" width={width}>
        <NoSelect fromLeftEdge minWidth={2} flexShrink={0}>
          <ThemedText color="success">{FIGURES.tick} </ThemedText>
        </NoSelect>
        <ThemedText dimColor>
          Advisor has reviewed the conversation and will apply the feedback{' '}
          <CtrlOToExpand />
        </ThemedText>
      </Box>
    )
  }

  return (
    <Box flexDirection="column" width={width}>
      <Box flexDirection="row">
        <NoSelect fromLeftEdge minWidth={2} flexShrink={0}>
          <ThemedText color="suggestion">● </ThemedText>
        </NoSelect>
        <ThemedText bold color="suggestion">
          Advisor
        </ThemedText>
        <ThemedText dimColor> ({model})</ThemedText>
      </Box>
      <MessageResponse>
        <Box flexDirection="column">
          {question ? (
            <ThemedText dimColor>Q: {question}</ThemedText>
          ) : null}
          <Markdown>{advice}</Markdown>
        </Box>
      </MessageResponse>
    </Box>
  )
})
