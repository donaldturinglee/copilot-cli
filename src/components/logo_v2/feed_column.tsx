import React from 'react'
import { Box } from '../../ink/components/box.js'
import { Divider } from '../design_system/divider.js'
import { calculateFeedWidth, Feed, type FeedConfig } from './feed.js'

export type FeedColumnProps = {
  feeds: FeedConfig[]
  maxWidth: number
}

export function FeedColumn({
  feeds,
  maxWidth,
}: FeedColumnProps): React.ReactNode {
  if (feeds.length === 0) return null
  const feedWidths = feeds.map(feed => calculateFeedWidth(feed))
  const maxOfAllFeeds = Math.max(...feedWidths)
  const actualWidth = Math.max(12, Math.min(maxOfAllFeeds, maxWidth))

  return (
    <Box flexDirection="column">
      {feeds.map((feed, index) => (
        <React.Fragment key={index}>
          <Feed config={feed} actualWidth={actualWidth} />
          {index < feeds.length - 1 ? (
            <Divider color="claude" width={actualWidth} />
          ) : null}
        </React.Fragment>
      ))}
    </Box>
  )
}
