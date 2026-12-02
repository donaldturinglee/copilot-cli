import React from 'react'
import { Text } from '../ink/components/text.js'
import type { GhPrStatusInfo } from '../utilities/gh_pr_status.js'

export function PrBadge({ pr }: { pr: GhPrStatusInfo | null }): React.ReactNode {
  if (!pr) return null
  const color =
    pr.state === 'MERGED'
      ? 'magenta'
      : pr.state === 'CLOSED'
        ? 'red'
        : pr.state === 'DRAFT'
          ? 'yellow'
          : 'green'
  return (
    <Text color={color}>
      PR #{pr.number} ({pr.state.toLowerCase()})
    </Text>
  )
}
