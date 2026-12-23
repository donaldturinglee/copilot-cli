import React, { createContext, useCallback, useContext, useMemo, useState } from 'react'

export type ExpandShellOutputContextValue = {
  isExpanded: boolean
  toggleExpanded: () => void
  setExpanded: (expanded: boolean) => void
}

const DEFAULT_EXPAND_CONTEXT: ExpandShellOutputContextValue = {
  isExpanded: false,
  toggleExpanded: () => {},
  setExpanded: () => {},
}

const ExpandShellOutputContext = createContext<ExpandShellOutputContextValue>(
  DEFAULT_EXPAND_CONTEXT,
)

export type ExpandShellOutputProviderProps = {
  initialExpanded?: boolean
  expanded?: boolean
  onToggle?: (nextExpanded: boolean) => void
  children: React.ReactNode
}

export function ExpandShellOutputProvider({
  initialExpanded = false,
  expanded: controlledExpanded,
  onToggle,
  children,
}: ExpandShellOutputProviderProps): React.ReactNode {
  const [internalExpanded, setInternalExpanded] = useState(initialExpanded)
  const isExpanded = controlledExpanded ?? internalExpanded

  const setExpanded = useCallback(
    (next: boolean) => {
      setInternalExpanded(next)
      onToggle?.(next)
    },
    [onToggle],
  )

  const toggleExpanded = useCallback(() => {
    setInternalExpanded(prev => {
      const next = !(controlledExpanded ?? prev)
      onToggle?.(next)
      return next
    })
  }, [controlledExpanded, onToggle])

  const value = useMemo<ExpandShellOutputContextValue>(
    () => ({
      isExpanded,
      toggleExpanded,
      setExpanded,
    }),
    [isExpanded, toggleExpanded, setExpanded],
  )

  return (
    <ExpandShellOutputContext.Provider value={value}>
      {children}
    </ExpandShellOutputContext.Provider>
  )
}

export function useExpandShellOutput(): ExpandShellOutputContextValue {
  return useContext(ExpandShellOutputContext)
}

export type TruncatedShellOutput = {
  head: string[]
  hiddenCount: number
  tail: string[]
}

/**
 * Truncates long shell output into leading `head` lines, `hiddenCount`, and
 * trailing `tail` lines when collapsed.
 */
export function truncateShellOutputLines(
  lines: readonly string[],
  maxCollapsedLines = 6,
): TruncatedShellOutput {
  if (maxCollapsedLines <= 0) {
    return {
      head: [],
      hiddenCount: lines.length,
      tail: [],
    }
  }

  if (lines.length <= maxCollapsedLines) {
    return {
      head: [...lines],
      hiddenCount: 0,
      tail: [],
    }
  }

  const headCount = Math.ceil(maxCollapsedLines / 2)
  const tailCount = maxCollapsedLines - headCount
  const head = lines.slice(0, headCount)
  const tail = tailCount > 0 ? lines.slice(lines.length - tailCount) : []
  const hiddenCount = lines.length - head.length - tail.length

  return {
    head,
    hiddenCount,
    tail,
  }
}
