export type ToolBatchItem = {
  toolName: string
  target?: string
}

export function formatToolUseBatchSummary(
  items: readonly ToolBatchItem[],
): string {
  if (items.length === 0) return 'No tools executed'
  if (items.length === 1) {
    const single = items[0]!
    return single.target
      ? `Used ${single.toolName} (${single.target})`
      : `Used ${single.toolName}`
  }

  const counts = new Map<string, number>()
  for (const item of items) {
    counts.set(item.toolName, (counts.get(item.toolName) ?? 0) + 1)
  }

  const parts: string[] = []
  for (const [name, count] of counts) {
    parts.push(count > 1 ? `${name} ×${count}` : name)
  }
  return `Executed ${items.length} tools: ${parts.join(', ')}`
}
