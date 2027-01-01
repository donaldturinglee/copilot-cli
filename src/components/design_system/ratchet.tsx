import React, { useLayoutEffect, useRef, useState } from 'react'
import { useTerminalSize } from '../../hooks/use_terminal_size.js'
import { Box, type BoxProps } from '../../ink/components/box.js'
import type { DOMElement } from '../../ink/dom.js'
import { measureElement } from '../../ink/measure_element.js'

export type RatchetProps = BoxProps & {
  /** Keep minimum height monotonically non-decreasing to prevent vertical flicker. */
  lock?: 'height' | 'always' | 'offscreen' | 'none'
}

export function Ratchet({
  lock = 'height',
  children,
  ...boxProps
}: RatchetProps): React.ReactNode {
  const ref = useRef<DOMElement | null>(null)
  const { rows } = useTerminalSize()
  const [minHeight, setMinHeight] = useState(0)

  useLayoutEffect(() => {
    if (lock === 'none' || !ref.current) return
    const { height } = measureElement(ref.current)
    const clamped = Math.min(height, Math.max(1, rows))
    if (clamped > minHeight) {
      setMinHeight(clamped)
    }
  })

  const clampedMinHeight =
    lock === 'none' ? undefined : Math.min(minHeight, Math.max(1, rows))

  return (
    <Box
      ref={ref}
      flexDirection="column"
      minHeight={clampedMinHeight}
      {...boxProps}
    >
      {children}
    </Box>
  )
}
