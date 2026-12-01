import { useEffect, useState } from 'react'
import {
  getTaskListId,
  listTasks,
  onTasksUpdated,
  type TaskItem,
} from '../utilities/tasks.js'

/**
 * Subscribes to the shared `~/.copilot/tasks/<taskListId>` board and returns
 * the live ordered list of `TaskItem` entries.
 */
export function useTasksV2(explicitTaskListId?: string): TaskItem[] {
  const [items, setItems] = useState<TaskItem[]>([])

  useEffect(() => {
    let cancelled = false
    const refresh = async () => {
      try {
        const listId = explicitTaskListId ?? getTaskListId()
        const loaded = await listTasks(listId)
        if (!cancelled) {
          setItems(loaded)
        }
      } catch {
        // Ignore transient disk read errors
      }
    }
    void refresh()
    const unsubscribe = onTasksUpdated(() => {
      void refresh()
    })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [explicitTaskListId])

  return items
}
