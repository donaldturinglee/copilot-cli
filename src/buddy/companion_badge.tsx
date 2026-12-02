import React from 'react'
import { Box } from '../ink/components/box.js'
import { Text } from '../ink/components/text.js'
import { renderCompanionAsciiSprite } from './sprites.js'
import type { Companion } from './types.js'

export function CompanionBadge({
  companion,
}: {
  companion: Companion
}): React.ReactNode {
  return (
    <Box flexDirection="row" gap={1}>
      <Text color="cyan">{renderCompanionAsciiSprite(companion)}</Text>
      <Text dimColor>
        {companion.name} ({companion.rarity} {companion.species})
      </Text>
    </Box>
  )
}
