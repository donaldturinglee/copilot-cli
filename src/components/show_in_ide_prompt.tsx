import React from 'react'
import { Text } from '../ink/components/text.js'

export function ShowInIdePrompt({ filePath }: { filePath: string }): React.ReactNode {
  return <Text dimColor>Reviewing diff in IDE: {filePath}</Text>
}
