import React from 'react'
import { ThemedText } from '../components/design_system/themed_text.js'
import { Box } from '../ink/components/box.js'
import { renderCompanionAsciiSprite } from './sprites.js'
import type { Companion } from './types.js'

export function CompanionBadge({
  companion,
}: {
  companion: Companion
}): React.ReactNode {
  return (
    <Box flexDirection="row" gap={1}>
      <ThemedText color="suggestion">
        {renderCompanionAsciiSprite(companion)}
      </ThemedText>
      <ThemedText dimColor>
        {companion.name} ({companion.rarity} {companion.species})
      </ThemedText>
    </Box>
  )
}
