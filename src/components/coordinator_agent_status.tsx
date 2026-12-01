import React from 'react'
import { Box } from '../ink/components/box.js'
import { useAppState } from '../state/app_state.js'
import { ThemedText } from './design_system/themed_text.js'

/**
 * Status line row displaying active Coordinator workers (`local_agent` & `in_process_teammate`).
 */
export function CoordinatorAgentStatus(): React.ReactNode {
  const tasks = useAppState(s => s.tasks)
  const workers = Object.values(tasks).filter(
    t =>
      (t.type === 'local_agent' || t.type === 'in_process_teammate') &&
      t.status === 'running',
  )

  if (workers.length === 0) {
    return null
  }

  return (
    <Box flexDirection="row" gap={1}>
      <ThemedText bold color="claude">
        Coordinator:
      </ThemedText>
      <ThemedText dimColor>
        {workers.length} active {workers.length === 1 ? 'worker' : 'workers'}
      </ThemedText>
    </Box>
  )
}
