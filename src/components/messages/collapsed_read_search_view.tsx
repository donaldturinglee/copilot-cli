import React, { memo } from 'react'
import { BLACK_CIRCLE } from '../../constants/figures.js'
import { Box } from '../../ink/components/box.js'
import { NoSelect } from '../../ink/components/no_select.js'
import {
  type CollapsedReadSearchGroup,
  formatActiveCollapsedReadSearchSummary,
  formatCollapsedReadSearchSummary,
} from '../../utilities/collapse_read_search.js'
import { CtrlOToExpand } from '../ctrl_o_to_expand.js'
import { ThemedText } from '../design_system/themed_text.js'
import { ToolUseLoader } from '../tool_use_loader.js'

export type CollapsedReadSearchViewProps = {
  group: CollapsedReadSearchGroup
  isActive?: boolean
}

export const CollapsedReadSearchView = memo(function CollapsedReadSearchView({
  group,
  isActive = false,
}: CollapsedReadSearchViewProps): React.ReactNode {
  const summary = isActive
    ? formatActiveCollapsedReadSearchSummary(group)
    : formatCollapsedReadSearchSummary(group)
  const tokens = summary.split(/(\d+)/)
  return (
    <Box flexDirection="row" marginTop={1}>
      {isActive ? (
        <ToolUseLoader shouldAnimate={true} isUnresolved={true} />
      ) : (
        <NoSelect fromLeftEdge minWidth={2} flexShrink={0}>
          <ThemedText dimColor>{BLACK_CIRCLE} </ThemedText>
        </NoSelect>
      )}
      <ThemedText dimColor={!isActive}>
        {tokens.map((part, idx) =>
          /^\d+$/.test(part) ? (
            <ThemedText key={idx} bold>
              {part}
            </ThemedText>
          ) : (
            <React.Fragment key={idx}>{part}</React.Fragment>
          ),
        )}
        {!isActive ? (
          <>
            {' '}
            <CtrlOToExpand />
          </>
        ) : null}
      </ThemedText>
    </Box>
  )
})
