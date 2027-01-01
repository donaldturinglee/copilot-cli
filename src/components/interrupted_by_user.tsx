import React from 'react'
import { ThemedText } from './design_system/themed_text.js'

export type InterruptedByUserProps = {
  reason?: string
}

export function InterruptedByUser({
  reason = 'Interrupted · What should Copilot do instead?',
}: InterruptedByUserProps): React.ReactNode {
  return <ThemedText dimColor>{reason}</ThemedText>
}
